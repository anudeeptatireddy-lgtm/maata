// public/nurse.js
//
// The live nurse board (PRD v2 Step 4) — a separate static page from the
// patient app, same reasoning as public/doctor.js: nothing in common with
// the voice-capture state machine, just "subscribe to alerts, show them,
// let a nurse acknowledge them." Reuses public/supabase-client.js's lazy
// singleton.
//
// Escalation rule: an alert unacknowledged for 120s turns its row red and
// the sound repeats — checked on a 5s poll against each visible alert's
// own age, not a second realtime round trip, since this is purely a
// function of wall-clock time already available locally.

import { getSupabase } from "./supabase-client.js";

const ESCALATE_AFTER_MS = 120 * 1000;
const PRIORITY = { danger: 0, urgent: 1, help: 2 };
const PASSCODE_KEY = "maata_nurse_passcode";
let passcode = sessionStorage.getItem(PASSCODE_KEY) || "";

const alertListEl = document.getElementById("alert-list");
const triageListEl = document.getElementById("triage-list");
const statFirstTry = document.getElementById("stat-first-try");
const statMedianAck = document.getElementById("stat-median-ack");

let alerts = new Map(); // id -> row
let audioCtx = null;

function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.4);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.4);
  } catch {
    // Audio can legitimately fail (autoplay policy before any user
    // gesture) — the visual pulse on an escalated row still carries the
    // alert either way.
  }
}

function fmtAge(createdAt) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000));
  return mins < 1 ? "just now" : `${mins} min`;
}

function render() {
  const sorted = [...alerts.values()]
    .filter((a) => a.status === "raised")
    .sort((a, b) => (PRIORITY[a.type] - PRIORITY[b.type]) || (new Date(a.created_at) - new Date(b.created_at)));

  if (sorted.length === 0) {
    alertListEl.innerHTML = `<div class="empty-note">No active alerts.</div>`;
    return;
  }

  alertListEl.innerHTML = sorted
    .map((a) => {
      const escalated = Date.now() - new Date(a.created_at).getTime() > ESCALATE_AFTER_MS;
      // The DB has a CHECK constraint on type (danger/urgent/help only),
      // but this still whitelists it before use rather than trusting that
      // holds forever — a future migration or an unrelated bug upstream
      // should never be able to turn `type` into an arbitrary CSS class
      // name or HTML content via this one row's own value.
      const safeType = PRIORITY.hasOwnProperty(a.type) ? a.type : "help";
      return `
        <div class="alert-row" data-id="${esc(a.id)}" data-type="${esc(safeType)}" data-escalated="${escalated}">
          <div class="alert-row__main">
            <span class="alert-row__token">${esc(a.token || "—")} <span class="alert-row__badge alert-row__badge--${esc(safeType)}">${esc(safeType)}</span></span>
            <span class="alert-row__meta">${esc(a.zone || "no zone")} · ${fmtAge(a.created_at)}${a.reason_text ? " · " + esc(a.reason_text) : ""}</span>
          </div>
          <button class="ack-btn" data-ack="${esc(a.id)}">Acknowledge</button>
        </div>`;
    })
    .join("");

  alertListEl.querySelectorAll("[data-ack]").forEach((btn) =>
    btn.addEventListener("click", () => ackAlert(btn.dataset.ack))
  );
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** Acknowledging goes through the server, never a direct anon-key update
 * — `alerts` RLS denies anon UPDATE entirely on purpose, specifically so
 * this can't be forged from the browser (a spoofed ack on a real danger
 * alert would be a patient-safety issue, not just a data-integrity one). */
async function ackAlert(id) {
  if (!passcode) { passcode = await promptForPasscode(); if (!passcode) return; }
  const res = await fetch("/api/ack-alert", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-doctor-passcode": passcode },
    body: JSON.stringify({ alertId: id }),
  });
  if (res.status === 401) {
    passcode = "";
    sessionStorage.removeItem(PASSCODE_KEY);
    alert("Wrong nurse passcode — try again.");
    return;
  }
  if (!res.ok) { alert("Could not acknowledge — try again."); return; }
  sessionStorage.setItem(PASSCODE_KEY, passcode);
  // Optimistic — the realtime UPDATE event will also arrive and re-confirm
  // this, but the nurse shouldn't wait on round-trip latency to see it gone.
  const row = alerts.get(id);
  if (row) { row.status = "acked"; render(); }
}

function promptForPasscode() {
  // A plain prompt() rather than a styled form — this is the one action
  // on the board that's actually gated, and it should stay out of the way
  // of the fast "see alert, tap acknowledge" loop. Asked once per tab
  // session (sessionStorage), not on every single acknowledgment.
  return Promise.resolve(window.prompt("Nurse passcode:") || "");
}

async function loadInitialAlerts(supabase) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data } = await supabase.from("alerts").select("*").gte("created_at", since).order("created_at", { ascending: true });
  (data || []).forEach((row) => alerts.set(row.id, row));
  render();
}

async function loadTriage(supabase) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [{ data: visits }, { data: dangerAlerts }] = await Promise.all([
    supabase.from("visits").select("*").gte("t_scan", since).order("t_scan", { ascending: false }),
    supabase.from("alerts").select("token").eq("type", "danger"),
  ]);
  const dangerTokens = new Set((dangerAlerts || []).map((a) => a.token));

  if (!visits || visits.length === 0) {
    triageListEl.innerHTML = `<div class="empty-note">No visits yet today.</div>`;
  } else {
    triageListEl.innerHTML = visits
      .map((v) => `
        <div class="triage-row">
          <span>${esc(v.token)} · ${esc(v.zone || "no zone")}</span>
          <span>
            ${v.t_intake_done ? "intake done" : "in progress"}
            ${dangerTokens.has(v.token) ? ` · <span class="triage-row__flag">⚠ danger</span>` : ""}
          </span>
        </div>`)
      .join("");
  }

  const totals = (visits || []).reduce((acc, v) => ({ first: acc.first + (v.first_try_items || 0), total: acc.total + (v.total_items || 0) }), { first: 0, total: 0 });
  statFirstTry.textContent = totals.total > 0 ? `${Math.round((totals.first / totals.total) * 100)}%` : "n/a";
}

async function loadMedianAckTime(supabase) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data } = await supabase.from("alerts").select("created_at, acked_at").eq("status", "acked").gte("created_at", since);
  const deltas = (data || [])
    .filter((a) => a.acked_at)
    .map((a) => (new Date(a.acked_at) - new Date(a.created_at)) / 1000)
    .sort((a, b) => a - b);
  if (deltas.length === 0) { statMedianAck.textContent = "n/a"; return; }
  const mid = deltas[Math.floor(deltas.length / 2)];
  statMedianAck.textContent = mid < 60 ? `${Math.round(mid)}s` : `${Math.round(mid / 60)}m`;
}

async function boot() {
  const supabase = await getSupabase();
  if (!supabase) {
    document.getElementById("main").innerHTML = `<div class="not-configured">Realtime isn't configured (SUPABASE_URL / SUPABASE_ANON_KEY) — nothing to show.</div>`;
    return;
  }

  await loadInitialAlerts(supabase);
  await Promise.all([loadTriage(supabase), loadMedianAckTime(supabase)]);

  supabase
    .channel("alerts-board")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "alerts" }, (payload) => {
      alerts.set(payload.new.id, payload.new);
      if (payload.new.status === "raised") beep();
      render();
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "alerts" }, (payload) => {
      alerts.set(payload.new.id, payload.new);
      render();
    })
    .subscribe();

  // 120s escalation + repeating sound — a pure function of wall-clock age,
  // so a light poll is correct here rather than needing another realtime
  // round trip for something that isn't actually a server-side event.
  setInterval(() => {
    let anyEscalated = false;
    for (const a of alerts.values()) {
      if (a.status === "raised" && Date.now() - new Date(a.created_at).getTime() > ESCALATE_AFTER_MS) anyEscalated = true;
    }
    if (anyEscalated) beep();
    render();
  }, 5000);

  setInterval(() => { loadTriage(supabase); loadMedianAckTime(supabase); }, 30000);
}

boot();
