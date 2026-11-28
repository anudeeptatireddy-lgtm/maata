// lib/mms-tts.js
//
// A genuinely local, offline TTS provider: Meta's MMS-TTS models, run by a
// small Python subprocess (scripts/tts_server.py) this file spawns and
// talks to over plain HTTP on localhost. This is the option that covers
// all three of this app's languages locally — Kokoro's Node.js/ONNX path
// (kokoro-js) was the first thing tried here and turned out to ship
// English voices only; MMS-TTS's Telugu/Hindi/Marathi checkpoints are the
// real local alternative (see README "Speech providers").
//
// LICENSE: facebook/mms-tts-{tel,hin,mar} are CC-BY-NC-4.0 — non-commercial
// use only. Fine for a hackathon submission; swap back to "bhashini" or
// "browser" (no such restriction) before any commercial deployment — see
// the PRD's own clinic-pricing business model.
//
// No model weights live in this repo or get downloaded into it: Hugging
// Face's `from_pretrained` caches each ~145 MB checkpoint to
// ~/.cache/huggingface/hub (or the platform equivalent) the first time a
// language is used — nothing to commit, nothing to .gitignore, because
// nothing is ever written inside the project folder.
//
// Requires Python 3 with `transformers`, `torch`, and `scipy` installed
// separately (see .env.example) — this file only spawns `python3`, it
// never tries to install anything.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(__dirname, "../scripts/tts_server.py");
const PORT = Number(process.env.MMS_TTS_PORT) || 5055;
const STARTUP_TIMEOUT_MS = 30000; // first call only — covers cold Python/torch import, not per-request latency

export const SUPPORTED_LANGUAGES = ["te", "hi", "mr"];

let proc = null;
let readyPromise = null;

/** Spawns scripts/tts_server.py once and resolves when it prints "READY".
 * Safe to call repeatedly — later calls reuse the same in-flight promise or
 * the already-started process. */
function ensureStarted() {
  if (readyPromise) return readyPromise;
  readyPromise = new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      readyPromise = null; // let the NEXT call try spawning again, rather than staying stuck on one failure forever
      reject(err);
    };

    try {
      proc = spawn("python3", [SCRIPT_PATH, String(PORT)], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      return fail(err);
    }

    const timer = setTimeout(() => fail(new Error(`MMS-TTS Python server did not report ready within ${STARTUP_TIMEOUT_MS}ms`)), STARTUP_TIMEOUT_MS);

    proc.stdout.on("data", (chunk) => {
      const line = chunk.toString();
      process.stdout.write(`[mms-tts] ${line}`);
      if (!settled && line.includes("READY")) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr.on("data", (chunk) => process.stderr.write(`[mms-tts] ${chunk.toString()}`));
    proc.on("error", fail); // e.g. ENOENT — no python3 on PATH
    proc.on("exit", (code) => {
      process.stderr.write(`[mms-tts] python process exited with code ${code}\n`);
      proc = null;
      if (!settled) fail(new Error(`MMS-TTS Python process exited (code ${code}) before reporting ready`));
      else readyPromise = null; // so a later call restarts it rather than hanging forever on a dead process
    });
  });
  return readyPromise;
}

/**
 * @param {{text: string, language: string}} opts
 * @returns {Promise<{audioBase64: string, mimeType: string}>}
 */
export async function mmsTts({ text, language }) {
  if (!SUPPORTED_LANGUAGES.includes(language)) {
    throw new Error(`MMS-TTS has no model for language "${language}". Supported: ${SUPPORTED_LANGUAGES.join(", ")}`);
  }
  await ensureStarted();
  const res = await fetch(`http://127.0.0.1:${PORT}/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `MMS-TTS server returned HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return { audioBase64: buf.toString("base64"), mimeType: "audio/wav" };
}

/** Called on server shutdown so the Python subprocess doesn't linger. */
export function stopMmsTts() {
  if (proc) {
    proc.kill();
    proc = null;
  }
  readyPromise = null;
}
