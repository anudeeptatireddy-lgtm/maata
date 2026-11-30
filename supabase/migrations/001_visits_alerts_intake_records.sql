-- supabase/migrations/001_visits_alerts_intake_records.sql
--
-- Checked into the repo so the actual RLS state is reviewable by reading
-- the codebase, not just by querying the live project — applied against
-- the real Supabase project via the Supabase MCP tools during development
-- (this file is the record of that, combined into one script; it was
-- originally four separate migrations as the design evolved mid-build —
-- see git history for `lib/handlers.js`/README if you want that story).
--
-- Three tables, two very different trust levels:
--   intake_records — patient name + full medical extraction. RLS enabled,
--     ZERO policies. The anon/publishable key can do nothing against it at
--     all; every read/write goes through this app's own /api/* routes
--     using the service_role key, server-side only (lib/supabase.js).
--   visits / alerts — operational/coordination data only (token, zone,
--     alert type, timestamps — no patient name, no full medical content
--     beyond a jsonb card summary). Deliberately more permissive, because
--     Supabase Realtime's postgres_changes needs an anon SELECT policy to
--     push row changes to the browser at all, and there are no real user
--     accounts in this hackathon build to scope that to instead. See
--     README "Patient details & data storage" / "Nurse board" for the
--     honest limits of this and what real auth would need.

-- ================================================================
-- intake_records
-- ================================================================
create table if not exists public.intake_records (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  patient_name text not null,
  patient_age text,
  patient_id text,
  doctor_to_visit text,
  language text not null,
  speaker text not null check (speaker in ('patient', 'attendant')),
  demo_mode boolean not null default false,
  danger_status text,
  transcript text,
  medicines jsonb not null default '[]'::jsonb,
  symptoms jsonb not null default '[]'::jsonb,
  skipped jsonb not null default '[]'::jsonb,
  unclear jsonb not null default '[]'::jsonb
);
alter table public.intake_records enable row level security;
-- No policies at all, on purpose — service_role only, see above.
create index if not exists intake_records_created_at_idx on public.intake_records (created_at desc);

-- ================================================================
-- visits / alerts
-- ================================================================
create table if not exists public.visits (
  token text primary key,
  zone text,
  card jsonb,
  first_try_items int default 0,
  total_items int default 0,
  t_scan timestamptz,
  t_intake_done timestamptz,
  t_called timestamptz,
  t_seen timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.alerts (
  id uuid primary key default gen_random_uuid(),
  token text,
  zone text,
  type text check (type in ('danger', 'urgent', 'help')),
  reason_text text,
  status text default 'raised' check (status in ('raised', 'acked')),
  created_at timestamptz default now(),
  acked_at timestamptz
);

alter table public.visits enable row level security;
alter table public.alerts enable row level security;

create index if not exists alerts_status_created_idx on public.alerts (status, created_at desc);
create index if not exists alerts_token_idx on public.alerts (token);

-- anon: INSERT + SELECT on both (SELECT needed for Realtime to push rows
-- to the browser at all — the patient's own status-strip subscription and
-- the nurse board's live feed both depend on it). UPDATE is allowed on
-- visits only (the patient app's own upsert-on-revisit, no safety-critical
-- state to forge there) and DENIED ENTIRELY on alerts — acknowledging an
-- alert can only happen through POST /api/ack-alert (service_role,
-- passcode-gated; see lib/handlers.js's handleAckAlert), specifically so
-- it can't be forged from the browser with the anon key — a spoofed ack
-- on a real danger alert would be a patient-safety issue, not just a
-- data-integrity one.
--
-- KNOWN, ACCEPTED GAP (not yet fixed — flagged by security review, logged
-- here rather than silently left): the visits UPDATE policy below accepts
-- any token, and visit tokens (e.g. "A127") are human-readable/guessable,
-- so anyone who knows or guesses a token can overwrite that visit's own
-- row (first_try_items/card/timestamps — operational data, not another
-- patient's name or a safety-critical ack). The real fix is the same
-- signed-proof-token pattern already used for POST /api/save-record
-- (lib/save-token.js), moved to a server endpoint for visit-completion
-- writes too; not done yet given the time this build had.
create policy "anon insert (raised only, unacked)" on public.alerts for insert to anon with check (status = 'raised' and acked_at is null);
create policy "anon select (realtime needs select to push rows)" on public.alerts for select to anon using (true);

create policy "anon insert" on public.visits for insert to anon with check (true);
create policy "anon select (realtime needs select to push rows)" on public.visits for select to anon using (true);
create policy "anon update own-token upsert" on public.visits for update to anon using (true) with check (true);
-- Deliberately no anon UPDATE policy on alerts.
