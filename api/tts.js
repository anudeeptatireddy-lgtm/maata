// api/tts.js — Vercel serverless function for POST /api/tts. Thin wrapper:
// all the real logic lives in lib/handlers.js, shared with the local dev
// server (server.js) so the two deployment targets never drift apart.
//
// Note: TTS_PROVIDER=mms (lib/mms-tts.js) spawns a local Python subprocess
// and only works on a real, long-lived machine — it can never work on
// Vercel's stateless functions. Simply never set TTS_PROVIDER=mms in this
// project's Vercel env vars; see lib/handlers.js and README "Speech
// providers" for the full explanation.
import { handleTts } from "../lib/handlers.js";
import { sendJson } from "../lib/http-utils.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { ok: false, error: "method not allowed" });
  }
  try {
    await handleTts(req, res);
  } catch (err) {
    console.error("tts handler crashed:", err);
    sendJson(res, 500, { ok: false, error: "internal error" });
  }
}
