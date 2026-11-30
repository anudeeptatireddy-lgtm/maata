// lib/supabase.js
//
// A thin client over Supabase's PostgREST API — plain `fetch()`, no
// @supabase/supabase-js package, same zero-dependency philosophy as the
// rest of this project. Always called with the SERVICE ROLE key, server
// side only: it bypasses Row Level Security entirely by design, which is
// exactly what we want here, since the `intake_records` table has RLS
// enabled with NO policies at all (see the migration in Supabase) — the
// anon/publishable key can do nothing against it, and the browser never
// holds Supabase credentials or talks to Supabase directly. Every read and
// write goes through this app's own /api/* routes instead.

const TABLE = "intake_records";

function assertConfigured(url, serviceRoleKey) {
  if (!url || !serviceRoleKey) {
    throw new Error("Supabase is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing)");
  }
}

/**
 * Inserts one completed intake as a row. Called once, when the doctor card
 * is generated — not progressively per-turn, since a half-finished
 * interview isn't a record worth a doctor's time yet.
 *
 * @param {{url: string, serviceRoleKey: string, record: object, fetchImpl?: typeof fetch}} opts
 * @returns {Promise<object>} the inserted row
 */
export async function saveIntakeRecord({ url, serviceRoleKey, record, fetchImpl = fetch }) {
  assertConfigured(url, serviceRoleKey);
  const res = await fetchImpl(`${url}/rest/v1/${TABLE}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Prefer: "return=representation",
    },
    body: JSON.stringify(record),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "<no body>");
    throw new Error(`Supabase insert failed (HTTP ${res.status}): ${body}`);
  }
  const rows = await res.json();
  return rows[0];
}

/**
 * Lists the most recent intake records, newest first — the doctor-facing
 * records list. Capped at `limit` (default 50) since this is a lookup
 * screen, not an export tool.
 *
 * @param {{url: string, serviceRoleKey: string, limit?: number, fetchImpl?: typeof fetch}} opts
 * @returns {Promise<object[]>}
 */
export async function listIntakeRecords({ url, serviceRoleKey, limit = 50, fetchImpl = fetch }) {
  assertConfigured(url, serviceRoleKey);
  const qs = new URLSearchParams({ order: "created_at.desc", limit: String(limit) });
  const res = await fetchImpl(`${url}/rest/v1/${TABLE}?${qs}`, {
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "<no body>");
    throw new Error(`Supabase list failed (HTTP ${res.status}): ${body}`);
  }
  return res.json();
}

/**
 * Marks one alert acknowledged. Server-side, service-role only — the
 * `alerts` table's RLS denies anon UPDATE entirely on purpose (see the
 * migration), specifically so acknowledging can't be forged/spoofed from
 * the browser the way it could with a direct anon-key update. See
 * lib/handlers.js's handleAckAlert for the passcode gate in front of this.
 *
 * @param {{url: string, serviceRoleKey: string, alertId: string, fetchImpl?: typeof fetch}} opts
 */
export async function ackAlert({ url, serviceRoleKey, alertId, fetchImpl = fetch }) {
  assertConfigured(url, serviceRoleKey);
  const res = await fetchImpl(`${url}/rest/v1/alerts?id=eq.${encodeURIComponent(alertId)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify({ status: "acked", acked_at: new Date().toISOString() }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "<no body>");
    throw new Error(`Supabase ack failed (HTTP ${res.status}): ${body}`);
  }
}
