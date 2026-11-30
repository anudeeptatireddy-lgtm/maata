// lib/save-token.js
//
// A short-lived, server-signed proof that the caller actually went through
// at least one real /api/extract round trip before being allowed to POST
// to /api/save-record. This does NOT prove the record's *content* is real
// (a client can still send whatever medicines/symptoms text it likes,
// same as any client-trusted form submission) — it only raises the cost
// of spamming fake records from "one raw POST" to "first make a
// correctly-shaped /api/extract call, which is itself rate-limited and
// size-capped". That is a real, meaningful floor, not full authentication;
// see lib/handlers.js's own comment on handleSaveRecord for the honest
// limits of this and what a real fix (signed-in patients/devices) would need.
//
// HMAC-SHA256 over `issuedAt`, keyed by a secret derived from
// SUPABASE_SERVICE_ROLE_KEY (never a dedicated env var the user has to set
// themselves just for this) — stable across serverless cold starts/instances
// since it's derived from an env var, not generated at runtime.

import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_TTL_MS = 30 * 60 * 1000; // a full intake realistically finishes well within this

function secretFrom(serviceRoleKey) {
  return createHmac("sha256", "maata-save-token-v1").update(serviceRoleKey).digest();
}

export function signSaveToken(serviceRoleKey) {
  const issuedAt = Date.now();
  const mac = createHmac("sha256", secretFrom(serviceRoleKey)).update(String(issuedAt)).digest("hex");
  return `${issuedAt}.${mac}`;
}

export function verifySaveToken(token, serviceRoleKey) {
  if (typeof token !== "string") return false;
  const [issuedAtStr, mac] = token.split(".");
  if (!issuedAtStr || !mac) return false;
  const issuedAt = Number(issuedAtStr);
  if (!Number.isFinite(issuedAt) || Date.now() - issuedAt > TOKEN_TTL_MS || issuedAt > Date.now()) return false;

  const expected = createHmac("sha256", secretFrom(serviceRoleKey)).update(issuedAtStr).digest("hex");
  const a = Buffer.from(mac, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
