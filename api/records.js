// api/records.js — Vercel serverless function for GET /api/records (the
// doctor records list, passcode-gated — see lib/handlers.js). Thin
// wrapper: all the real logic lives in lib/handlers.js, shared with the
// local dev server (server.js) so the two deployment targets never drift
// apart.
import { handleListRecords } from "../lib/handlers.js";
import { sendJson } from "../lib/http-utils.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { ok: false, error: "method not allowed" });
  }
  try {
    await handleListRecords(req, res);
  } catch (err) {
    console.error("records handler crashed:", err);
    sendJson(res, 500, { ok: false, error: "internal error" });
  }
}
