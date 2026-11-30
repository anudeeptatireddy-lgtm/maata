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

const buckets = new Map(); // key -> {count, windowStart, windowMs, max}

// Bounds how many distinct keys this can hold at once — otherwise a caller
// that can make `allow()` see many distinct keys grows this Map forever
// within one instance's lifetime. A hard cap plus opportunistic sweeping of
// expired entries bounds memory without needing a scheduled background job
// (which a serverless function has no good place to run anyway).
const MAX_BUCKETS = 5000;

function sweepExpired(now) {
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart > bucket.windowMs) buckets.delete(key);
  }
}

/** Finds the oldest entry that is safe to evict: one that is NOT currently
 * at or over its own limit. Evicting an exhausted bucket would hand that
 * exact caller a fresh budget on demand — flood enough new keys and you
 * reset your own rate limit at will, trading one bypass for another. If
 * every tracked bucket happens to be exhausted (every single caller
 * currently at their own limit — an extreme, unlikely case), there is no
 * safe eviction candidate at all. */
function evictOldestWithBudget() {
  for (const [key, bucket] of buckets) {
    if (bucket.count < bucket.max) {
      buckets.delete(key);
      return true;
    }
  }
  return false;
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
      // Three options when still full after sweeping, worst to best:
      // clearing the whole map resets every live counter at once (a
      // bypass — flood enough distinct keys and whoever you're targeting
      // gets a fresh budget too); evicting the oldest entry UNCONDITIONALLY
      // is also a bypass, just a narrower one (evict your OWN
      // already-exhausted bucket by flooding new keys, and your own limit
      // resets); evicting the oldest entry that still has budget left never
      // helps an attacker reset their own exhausted bucket, since an
      // exhausted one is deliberately never chosen. If literally everything
      // tracked is simultaneously exhausted (every caller at their own
      // limit — extreme and unlikely), there is no safe eviction target, so
      // this one specific new key is refused rather than evicting something
      // unsafe; that is not a global refusal, every other already-tracked
      // caller is unaffected.
      if (buckets.size >= MAX_BUCKETS && !evictOldestWithBudget()) {
        return false;
      }
    }
    buckets.set(key, { count: 1, windowStart: now, windowMs, max });
    return true;
  }
  if (bucket.count >= max) return false;
  bucket.count += 1;
  return true;
}

const IPV4_OR_IPV6_RE = /^[0-9a-fA-F.:]{2,45}$/; // loose shape check, not a full validator — just rejects junk as a rate-limit key

/** @param {{headers: object, socket?: {remoteAddress?: string}}} req
 *
 * `X-Forwarded-For`/`X-Real-IP` are only ever trustworthy when something
 * you control sits in front of this process and overwrites them with the
 * connection it actually observed — otherwise any client can set either
 * header directly and hand us whatever IP it likes, trivially defeating
 * per-IP rate limiting. This app has exactly one such trusted proxy:
 * Vercel's own edge, in front of every deployment, which sets `VERCEL=1`
 * in the function's environment itself (not something a request can
 * influence). So these headers are read ONLY when `process.env.VERCEL` is
 * set; the local dev server (`node server.js`, no proxy in front of it at
 * all) always uses the raw socket address, full stop — a client talking
 * directly to it could set these headers to anything and they'd be
 * ignored. When trusted, the RIGHTMOST `X-Forwarded-For` entry is used
 * (the one Vercel's single edge hop appends after whatever a client
 * prepended), per the standard "N trusted hops -> N-th from the right"
 * convention for exactly one trusted hop. */
export function clientIp(req) {
  if (process.env.VERCEL) {
    const real = req.headers["x-real-ip"];
    if (typeof real === "string" && IPV4_OR_IPV6_RE.test(real.trim())) return real.trim();

    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.length) {
      const parts = fwd.split(",").map((p) => p.trim());
      const last = parts[parts.length - 1];
      if (IPV4_OR_IPV6_RE.test(last)) return last;
    }
  }
  return req.socket?.remoteAddress || "unknown";
}
