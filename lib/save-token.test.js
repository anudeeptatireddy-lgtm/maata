// lib/save-token.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { signSaveToken, verifySaveToken } from "./save-token.js";

const KEY = "fake-service-role-key";
const OTHER_KEY = "a-different-key";

test("a token signed with a key verifies against that same key", () => {
  const token = signSaveToken(KEY);
  assert.equal(verifySaveToken(token, KEY), true);
});

test("a token signed with one key does not verify against a different key", () => {
  const token = signSaveToken(KEY);
  assert.equal(verifySaveToken(token, OTHER_KEY), false);
});

test("a tampered token (different issuedAt, same mac) is rejected", () => {
  const token = signSaveToken(KEY);
  const [, mac] = token.split(".");
  const tampered = `${Date.now() + 1000}.${mac}`;
  assert.equal(verifySaveToken(tampered, KEY), false);
});

test("garbage input never throws, just fails verification", () => {
  assert.equal(verifySaveToken(undefined, KEY), false);
  assert.equal(verifySaveToken(null, KEY), false);
  assert.equal(verifySaveToken("", KEY), false);
  assert.equal(verifySaveToken("not-a-real-token", KEY), false);
  assert.equal(verifySaveToken("123.456.789", KEY), false);
  assert.equal(verifySaveToken({}, KEY), false);
});

test("a token from the future (clock skew / forged issuedAt) is rejected", () => {
  const future = `${Date.now() + 10 * 60 * 1000}.deadbeef`;
  assert.equal(verifySaveToken(future, KEY), false);
});

test("an expired token (older than the TTL) is rejected", () => {
  // Build a validly-signed token for an issuedAt far in the past by
  // reaching into the same construction signSaveToken uses, rather than
  // waiting 30 real minutes in a test.
  const secret = createHmac("sha256", "maata-save-token-v1").update(KEY).digest();
  const issuedAt = Date.now() - 31 * 60 * 1000;
  const mac = createHmac("sha256", secret).update(String(issuedAt)).digest("hex");
  assert.equal(verifySaveToken(`${issuedAt}.${mac}`, KEY), false);
});
