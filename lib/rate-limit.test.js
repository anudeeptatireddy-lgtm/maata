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

test("once the bucket map is genuinely full of live keys, a fresh key still gets a budget (single oldest-entry eviction, not a blanket refusal or a full clear)", () => {
  // Saturate the map with distinct, still-live keys (short window, none
  // expired yet). Two bad fallbacks to rule out here: clearing the whole
  // map would reset every real counter at once (itself a bypass — flood
  // enough keys and whoever you're targeting gets a fresh budget too);
  // refusing every new key while full is its own denial-of-service lever
  // against every other legitimate caller. The real fix evicts just the
  // single oldest entry, so a fresh key always succeeds...
  const first = `attack-target-${Math.random()}`;
  allow(first, { max: 1, windowMs: 60000 }); // the oldest entry — eviction's first candidate
  for (let i = 0; i < 5000; i++) {
    allow(`flood-${i}-${Math.random()}`, { max: 1, windowMs: 60000 });
  }
  const freshKey = `after-flood-${Math.random()}`;
  assert.equal(allow(freshKey, { max: 1, windowMs: 60000 }), true, "a fresh key must still get a budget once the map is full, not be refused outright");
  // ...and its own normal limit is still enforced correctly afterward.
  assert.equal(allow(freshKey, { max: 1, windowMs: 60000 }), false);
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
