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

const buckets = new Map(); // key -> {count, windowStart, windowMs}

// Bounds how many distinct keys this can hold at once — otherwise a caller
// that can make `allow()` see many distinct keys (lots of real distinct
// IPs, or a spoofed-IP flood before clientIp()'s own trust fix below)
// grows this Map forever within one instance's lifetime. A hard cap plus
// opportunistic sweeping of expired entries bounds memory without needing
// a scheduled background job (which a serverless function has no good
// place to run anyway).
const MAX_BUCKETS = 5000;

function sweepExpired(now) {
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart > bucket.windowMs) buckets.delete(key);
  }
}

/**
 * @param {string} key - e.g. `${routeName}:${ip}`
 * @param {{max: number, windowMs: number}} opts
 * @returns {boolean} true if this call is within the limit (and counts against it)
 */
export function allow(key, { max, windowMs }) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now - bucket.windowStart > windowMs) {
    if (buckets.size >= MAX_BUCKETS) {
      sweepExpired(now);
      // Degenerate case: still full of genuinely-live keys after sweeping.
      // Clearing everything is crude, but it bounds memory definitively and
      // only costs some already-tracked callers a fresh budget early —
      // better than unbounded growth, and honestly documented rather than
      // silently left unbounded.
      if (buckets.size >= MAX_BUCKETS) buckets.clear();
    }
    buckets.set(key, { count: 1, windowStart: now, windowMs });
    return true;
  }
  if (bucket.count >= max) return false;
  bucket.count += 1;
  return true;
}

const IPV4_OR_IPV6_RE = /^[0-9a-fA-F.:]{2,45}$/; // loose shape check, not a full validator — just rejects junk as a rate-limit key

/** @param {{headers: object, socket?: {remoteAddress?: string}}} req
 * Trusts X-Forwarded-For only as "a proxy we sit behind appended the real
 * connecting IP as the LAST entry" — the standard convention for a single
 * trusted reverse proxy (Vercel's edge, in front of every deployment here).
 * The client can freely set its own X-Forwarded-For with fake entries
 * prepended, but the proxy appends the IP it actually observed after
 * those, so the rightmost entry is the one worth trusting; reading the
 * leftmost (the previous version of this function) let a client hand us
 * any IP string it liked, trivially defeating the limiter by just
 * rotating that header. x-real-ip, when present, is a single value the
 * proxy sets directly and is preferred when available. Falls back to the
 * raw socket for the local dev server, which has no proxy in front of it
 * at all. */
export function clientIp(req) {
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && IPV4_OR_IPV6_RE.test(real.trim())) return real.trim();

  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) {
    const parts = fwd.split(",").map((p) => p.trim());
    const last = parts[parts.length - 1];
    if (IPV4_OR_IPV6_RE.test(last)) return last;
  }
  return req.socket?.remoteAddress || "unknown";
}
