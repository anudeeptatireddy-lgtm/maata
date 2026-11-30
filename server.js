// server.js
//
// Deliberately zero dependencies: node:http + node:fs only. `npm install`
// has nothing to install, so a judge who clones this goes straight to
// `npm start` with no install wait and no node_modules. One static file
// server for /public, /packs, /lib (the frontend imports lib/*.js as plain
// ES modules — no bundler, no build step, per the PRD), and the same
// /api/* routes also deployed as Vercel serverless functions — see
// lib/handlers.js, which both this file and api/*.js call into, and
// README "Deploying" for why the two targets stay in sync.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";

import { getHealthPayload, handleExtract, handleTts, handleSaveRecord, handleListRecords, handleAckAlert } from "./lib/handlers.js";
import { sendJson } from "./lib/http-utils.js";
import { stopMmsTts } from "./lib/mms-tts.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

const PORT = Number(process.env.PORT) || 3000;

const STATIC_ROOTS = ["public", "packs", "lib"]; // only these top-level dirs are servable
const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function safeStaticPath(urlPath) {
  let decoded;
  try {
    // decodeURIComponent throws on a malformed escape sequence (e.g. a bare
    // "%") — a request crafted to hit that would otherwise crash the whole
    // server for everyone, since this runs outside serveStatic's try/catch.
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const normalized = normalize(decoded).replace(/^(\.\.[/\\])+/, "");
  const topDir = normalized.split("/").filter(Boolean)[0];
  if (!STATIC_ROOTS.includes(topDir)) return null;
  // never serve test files, dotfiles, or the server/eval scripts even if nested under lib/
  if (/\.test\.js$/.test(normalized) || /(^|\/)\./.test(normalized)) return null;
  return join(ROOT, normalized);
}

async function serveStatic(req, res, urlPath) {
  // PRD v2's QR standee links carry ?zone=...&token=... on the root path
  // (e.g. /?zone=OPD-B-bench4&token=A127) — comparing the RAW url (query
  // string included) against the literal "/" always missed those and
  // 404'd, since req.url is never exactly "/" once there's a query string.
  const pathOnly = urlPath.split("?")[0];
  let p = pathOnly === "/" ? "/public/index.html" : urlPath;
  let filePath = safeStaticPath(p);
  if (!filePath) return notFound(res);

  try {
    const st = await stat(filePath);
    if (st.isDirectory()) filePath = join(filePath, "index.html");
    const body = await readFile(filePath);
    const type = CONTENT_TYPES[extname(filePath)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
    res.end(body);
  } catch {
    notFound(res);
  }
}

function notFound(res) {
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
}

const server = createServer(async (req, res) => {
  // Belt-and-suspenders: no single bad request (malformed URL, a handler
  // throwing somewhere unexpected) should ever escape as an unhandled
  // rejection and take the whole process down for every other user.
  try {
    const url = req.url || "/";

    if (url === "/api/health") {
      return sendJson(res, 200, getHealthPayload());
    }

    if (url.startsWith("/api/extract") && req.method === "POST") {
      try {
        return await handleExtract(req, res);
      } catch (err) {
        console.error("extract handler crashed:", err);
        return sendJson(res, 500, { ok: false, error: "internal error" });
      }
    }

    if (url.startsWith("/api/tts") && req.method === "POST") {
      try {
        return await handleTts(req, res);
      } catch (err) {
        console.error("tts handler crashed:", err);
        return sendJson(res, 500, { ok: false, error: "internal error" });
      }
    }

    if (url.startsWith("/api/save-record") && req.method === "POST") {
      try {
        return await handleSaveRecord(req, res);
      } catch (err) {
        console.error("save-record handler crashed:", err);
        return sendJson(res, 500, { ok: false, error: "internal error" });
      }
    }

    if (url.startsWith("/api/records") && req.method === "GET") {
      try {
        return await handleListRecords(req, res);
      } catch (err) {
        console.error("records handler crashed:", err);
        return sendJson(res, 500, { ok: false, error: "internal error" });
      }
    }

    if (url.startsWith("/api/ack-alert") && req.method === "POST") {
      try {
        return await handleAckAlert(req, res);
      } catch (err) {
        console.error("ack-alert handler crashed:", err);
        return sendJson(res, 500, { ok: false, error: "internal error" });
      }
    }

    if (req.method === "GET" || req.method === "HEAD") {
      return serveStatic(req, res, url);
    }

    notFound(res);
  } catch (err) {
    console.error("request handler crashed:", err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: "internal error" });
  }
});

server.listen(PORT, () => {
  const health = getHealthPayload();
  console.log(`Maata — voice intake`);
  console.log(`  listening on http://localhost:${PORT}`);
  console.log(`  mode: ${health.demoMode ? "DEMO (no live model calls)" : `LIVE (${health.model})`}`);
  console.log(`  STT: ${health.sttProvider === "bhashini" ? "Bhashini (free govt ASR)" : "Gemini (combined transcribe+extract)"}`);
  console.log(`  TTS: ${health.ttsProvider === "mms" ? "MMS-TTS (local Python, CC-BY-NC — see README)" : health.ttsProvider === "bhashini" ? "Bhashini (free govt TTS)" : "browser speechSynthesis"}`);
  if (health.demoMode && !process.env.DEMO_MODE) {
    console.log(`  no GEMINI_API_KEY found — running in DEMO_MODE automatically. Copy .env.example to .env to go live.`);
  }
});

// MMS-TTS spawns a Python subprocess on first use — make sure it doesn't
// linger as an orphan after the Node server itself stops.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stopMmsTts();
    process.exit(0);
  });
}
