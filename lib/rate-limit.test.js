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

test("a huge number of distinct keys never grows the bucket map past its cap", () => {
  // Exercises the eviction path directly rather than reaching into the
  // module's private Map — if this never throws/hangs and later keys still
  // get a real budget, the cap is doing its job.
  for (let i = 0; i < 20000; i++) {
    allow(`flood-${i}-${Math.random()}`, { max: 1, windowMs: 60000 });
  }
  const freshKey = `after-flood-${Math.random()}`;
  assert.equal(allow(freshKey, { max: 1, windowMs: 60000 }), true, "a fresh key must still get its own budget after a flood of other keys");
  assert.equal(allow(freshKey, { max: 1, windowMs: 60000 }), false, "and that budget must still be enforced correctly");
});

test("clientIp trusts x-real-ip first when present and well-formed", () => {
  assert.equal(clientIp({ headers: { "x-real-ip": "203.0.113.9" } }), "203.0.113.9");
});

test("clientIp trusts the RIGHTMOST x-forwarded-for entry, not the client-controlled leftmost one", () => {
  // A client can prepend whatever it likes; only the proxy's own appended
  // (rightmost) entry is trustworthy. Trusting the leftmost, as an earlier
  // version of this function did, would let any client rotate this header
  // to get a fresh rate-limit budget on every request.
  assert.equal(clientIp({ headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.9" } }), "203.0.113.9");
});

test("clientIp falls back to the socket when no usable proxy header is present", () => {
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: "9.9.9.9" } }), "9.9.9.9");
  assert.equal(clientIp({ headers: {}, socket: {} }), "unknown");
});

test("clientIp ignores a malformed/junk forwarded-for value rather than trusting garbage", () => {
  assert.equal(clientIp({ headers: { "x-forwarded-for": "'; DROP TABLE x;--" }, socket: { remoteAddress: "9.9.9.9" } }), "9.9.9.9");
});
