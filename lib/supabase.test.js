// lib/supabase.test.js
//
// No real Supabase credentials are needed to test the request-building
// logic here, since PostgREST's request/response shape is stable, public
// API contract (unlike Bhashini's, which genuinely needed a disclaimer —
// see lib/bhashini.js). These tests inject a fake `fetch` and verify the
// right requests get built and responses parsed, including failure paths.

import { test } from "node:test";
import assert from "node:assert/strict";
import { saveIntakeRecord, listIntakeRecords } from "./supabase.js";

const URL = "https://fake-project.supabase.co";
const KEY = "fake-service-role-key";

function jsonResponse(body, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

test("saveIntakeRecord POSTs to the right table with both auth headers and Prefer: return=representation", async () => {
  let captured;
  const fetchImpl = async (url, opts) => {
    captured = { url, opts };
    return jsonResponse([{ id: "abc-123", patient_name: "Lakshmamma" }]);
  };
  const row = await saveIntakeRecord({ url: URL, serviceRoleKey: KEY, record: { patient_name: "Lakshmamma" }, fetchImpl });

  assert.equal(captured.url, `${URL}/rest/v1/intake_records`);
  assert.equal(captured.opts.method, "POST");
  assert.equal(captured.opts.headers.apikey, KEY);
  assert.equal(captured.opts.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(captured.opts.headers.Prefer, "return=representation");
  assert.equal(JSON.parse(captured.opts.body).patient_name, "Lakshmamma");
  assert.equal(row.id, "abc-123");
});

test("saveIntakeRecord throws a clear error on a non-ok response, without crashing", async () => {
  const fetchImpl = async () => jsonResponse({ message: "permission denied" }, false, 403);
  await assert.rejects(
    () => saveIntakeRecord({ url: URL, serviceRoleKey: KEY, record: {}, fetchImpl }),
    /Supabase insert failed \(HTTP 403\)/
  );
});

test("listIntakeRecords orders by created_at desc and respects the limit", async () => {
  let captured;
  const fetchImpl = async (url) => {
    captured = url;
    return jsonResponse([{ id: "1" }, { id: "2" }]);
  };
  const rows = await listIntakeRecords({ url: URL, serviceRoleKey: KEY, limit: 10, fetchImpl });

  assert.match(captured, /order=created_at\.desc/);
  assert.match(captured, /limit=10/);
  assert.equal(rows.length, 2);
});

test("both functions refuse to run with missing config, before ever calling fetch", async () => {
  let fetchCalled = false;
  const fetchImpl = async () => { fetchCalled = true; return jsonResponse([]); };

  await assert.rejects(() => saveIntakeRecord({ url: "", serviceRoleKey: "", record: {}, fetchImpl }), /not configured/);
  await assert.rejects(() => listIntakeRecords({ url: "", serviceRoleKey: "", fetchImpl }), /not configured/);
  assert.equal(fetchCalled, false);
});
