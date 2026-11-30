// lib/rate-limit.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { allow, clientIp } from "./rate-limit.js";

test("allows up to max calls in a window, then refuses", () => {
  const key = `test-${Math.random()}`;
  for (let i = 0; i < 3; i++) {
    assert.equal(allow(key, { max: 3, windowMs: 60000 }), true, `call ${i + 1} should be allowed`);
  }
  assert.equal(allow(key, { max: 3, windowMs: 60000 }), false, "the 4th call in the same window must be refused");
});

test("different keys get independent budgets", () => {
  const a = `test-a-${Math.random()}`;
  const b = `test-b-${Math.random()}`;
  assert.equal(allow(a, { max: 1, windowMs: 60000 }), true);
  assert.equal(allow(a, { max: 1, windowMs: 60000 }), false);
  assert.equal(allow(b, { max: 1, windowMs: 60000 }), true, "a different key must not share a's exhausted budget");
});

test("once the map is full of keys that still have budget left, a fresh key succeeds by evicting the oldest one of those", () => {
  // Each flood entry has headroom (max: 5, called once — count 1 < max 5),
  // so each is a valid, safe eviction candidate. This is the normal case:
  // memory stays bounded without needing a scheduled sweep job.
  for (let i = 0; i < 5000; i++) {
    allow(`flood-b-${i}-${Math.random()}`, { max: 5, windowMs: 60000 });
  }
  const freshKey = `after-flood-b-${Math.random()}`;
  assert.equal(allow(freshKey, { max: 1, windowMs: 60000 }), true, "a fresh key must still get a budget once the map is full of evictable entries");
  assert.equal(allow(freshKey, { max: 1, windowMs: 60000 }), false, "and its own limit is still enforced correctly afterward");
});

test("an attacker cannot reset their OWN exhausted bucket by flooding new keys to force its eviction", () => {
  // This is the actual bypass the naive 'evict the oldest entry,
  // unconditionally' version had: get rate-limited, then flood enough new
  // (also-immediately-exhausted) keys to push your own old, over-limit
  // bucket out of the map, and your next request creates a brand new
  // bucket with a fresh budget. The fix must never pick an exhausted
  // bucket as an eviction target, so the attacker's own limit must hold
  // even after a flood that fills the map to capacity.
  const target = `attack-target-c-${Math.random()}`;
  assert.equal(allow(target, { max: 1, windowMs: 60000 }), true); // uses up the target's only call
  assert.equal(allow(target, { max: 1, windowMs: 60000 }), false, "sanity check: target is exhausted before the flood even starts");

  for (let i = 0; i < 6000; i++) {
    // Each flood key also has max: 1 and is called exactly once, so it is
    // ALSO immediately exhausted — there is no evictable (non-exhausted)
    // entry anywhere in the map for most of this flood, which is exactly
    // the adversarial case: everything tracked is at its own limit.
    allow(`flood-c-${i}-${Math.random()}`, { max: 1, windowMs: 60000 });
  }

  assert.equal(allow(target, { max: 1, windowMs: 60000 }), false, "the target's own exhausted bucket must still be present and still refused after the flood — never evicted just because it was old");
});

test("clientIp ignores x-real-ip / x-forwarded-for entirely when not running on Vercel (no trusted proxy in front)", () => {
  const savedVercel = process.env.VERCEL;
  delete process.env.VERCEL;
  try {
    assert.equal(
      clientIp({ headers: { "x-real-ip": "203.0.113.9" }, socket: { remoteAddress: "10.0.0.1" } }),
      "10.0.0.1",
      "a client talking directly to the local dev server could set x-real-ip to anything — it must be ignored"
    );
    assert.equal(
      clientIp({ headers: { "x-forwarded-for": "203.0.113.9" }, socket: { remoteAddress: "10.0.0.1" } }),
      "10.0.0.1"
    );
  } finally {
    if (savedVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = savedVercel;
  }
});

test("clientIp trusts x-real-ip / the rightmost x-forwarded-for entry only when VERCEL is set", () => {
  const savedVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    assert.equal(clientIp({ headers: { "x-real-ip": "203.0.113.9" } }), "203.0.113.9");
    // The rightmost entry is the one Vercel's single trusted edge hop
    // appends after whatever a client prepended — trusting the leftmost
    // would let any client rotate the header for a fresh budget at will.
    assert.equal(clientIp({ headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.9" } }), "203.0.113.9");
  } finally {
    if (savedVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = savedVercel;
  }
});

test("clientIp falls back to the socket when no usable proxy header is present", () => {
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: "9.9.9.9" } }), "9.9.9.9");
  assert.equal(clientIp({ headers: {}, socket: {} }), "unknown");
});

test("clientIp ignores a malformed/junk forwarded-for value even when VERCEL is set", () => {
  const savedVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    assert.equal(clientIp({ headers: { "x-forwarded-for": "'; DROP TABLE x;--" }, socket: { remoteAddress: "9.9.9.9" } }), "9.9.9.9");
  } finally {
    if (savedVercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = savedVercel;
  }
});
