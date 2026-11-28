// api/health.js — Vercel serverless function. Thin wrapper: all the real
// logic lives in lib/handlers.js, shared with the local dev server
// (server.js) so the two deployment targets never drift apart.
import { getHealthPayload } from "../lib/handlers.js";

export default function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.statusCode = 200;
  res.end(JSON.stringify(getHealthPayload()));
}
