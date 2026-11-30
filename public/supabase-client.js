// public/supabase-client.js
//
// A thin, lazy singleton around the official Supabase JS client, loaded
// straight from a CDN as a real ES module (esm.sh) — no npm install, no
// build step, same "npm install has nothing to do" promise as the rest of
// this project. This is the ONE place in the browser allowed to hold the
// anon/publishable key, which is safe to expose client-side by design
// (its security model is Row Level Security, not secrecy) — unlike
// SUPABASE_SERVICE_ROLE_KEY, which never leaves the server (see
// lib/supabase.js and README "Patient details & data storage").
//
// Used for the PRD v2 "nurse board" surfaces: visits/alerts, both realtime,
// both RLS'd to "anon can read/write" at a deliberately honest, hackathon-
// demo trust level (see the migration's own comment) — NOT the same
// lockdown as intake_records, which holds actual patient name + medical
// data and is only ever touched server-side.

let clientPromise = null;

/** @returns {Promise<import('@supabase/supabase-js').SupabaseClient|null>}
 * null when realtime isn't configured (missing SUPABASE_URL/ANON_KEY) —
 * callers should treat that as "this feature is simply off", not an error,
 * same as the rest of this app's optional-provider pattern. */
export async function getSupabase() {
  if (clientPromise) return clientPromise;
  clientPromise = (async () => {
    const health = await fetch("/api/health").then((r) => r.json()).catch(() => null);
    if (!health?.realtime) return null;
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    return createClient(health.realtime.supabaseUrl, health.realtime.supabaseAnonKey);
  })();
  return clientPromise;
}
