// lib/rate-limit.js
//
// A minimal, in-memory, fixed-window rate limiter. HONEST LIMITATION: on
// Vercel's serverless functions this state lives in ONE warm instance —
// a sustained attacker whose requests land on several different cold
// instances gets a separate budget on each, so this is a real deterrent
// against a single client hammering one warm path, not a guarantee against
// distributed abuse. A real fix needs a shared store (Upstash/Redis, or a
// Supabase table) keyed across all instances; this is the honest, zero-
// dependency stand-in for a hackathon deployment, not a claim that it's
// bulletproof. Still correct and sufficient for the local dev server,
// which is a single process.

const buckets = new Map(); // key -> {count, windowStart}

/**
 * @param {string} key - e.g. `${routeName}:${ip}`
 * @param {{max: number, windowMs: number}} opts
 * @returns {boolean} true if this call is within the limit (and counts against it)
 */
export function allow(key, { max, windowMs }) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now - bucket.windowStart > windowMs) {
    buckets.set(key, { count: 1, windowStart: now });
    return true;
  }
  if (bucket.count >= max) return false;
  bucket.count += 1;
  return true;
}

/** @param {{headers: object, socket?: {remoteAddress?: string}}} req */
export function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}
