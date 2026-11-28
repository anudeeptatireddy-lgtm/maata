// api/extract.js — Vercel serverless function for POST /api/extract. Thin
// wrapper: all the real logic lives in lib/handlers.js, shared with the
// local dev server (server.js) so the two deployment targets never drift
// apart.
import { handleExtract } from "../lib/handlers.js";
import { sendJson } from "../lib/http-utils.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { ok: false, error: "method not allowed" });
  }
  try {
    await handleExtract(req, res);
  } catch (err) {
    console.error("extract handler crashed:", err);
    sendJson(res, 500, { ok: false, error: "internal error" });
  }
}
