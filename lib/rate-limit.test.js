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

test("clientIp prefers the first entry of x-forwarded-for, falling back to the socket", () => {
  assert.equal(clientIp({ headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" } }), "1.2.3.4");
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: "9.9.9.9" } }), "9.9.9.9");
  assert.equal(clientIp({ headers: {}, socket: {} }), "unknown");
});
