// public/doctor.js
//
// The doctor-facing records list — a separate, static page from the main
// patient-facing app (public/app.js), since it has nothing in common with
// it: no voice capture, no state machine, just "enter a passcode, see a
// list". Gated by a shared passcode (DOCTOR_PASSCODE, checked server-side
// in lib/handlers.js) stored in sessionStorage once entered.
//
// HONESTY NOTE: a shared passcode is NOT real authentication — it's one
// secret, known to everyone who should see this list, with no per-doctor
// identity, no audit trail of who viewed what, and no expiry beyond the
// browser tab closing. It exists only to stop a random visitor to this
// public URL from casually finding patient records with zero friction.
// Before any real clinical use, replace this with real per-user auth
// (Supabase Auth would be the natural fit, since the database is already
// Supabase) and move the RLS policy from "no policies, service_role only"
// to one keyed on the signed-in doctor's identity.

const PASSCODE_KEY = "maata_doctor_passcode";

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const root = document.getElementById("screen-root");

async function boot() {
  const saved = sessionStorage.getItem(PASSCODE_KEY);
  if (saved) {
    const ok = await loadRecords(saved);
    if (ok) return;
    sessionStorage.removeItem(PASSCODE_KEY);
  }
  renderLogin();
}

function renderLogin(error) {
  root.innerHTML = `
    <div class="wordmark">Maata</div>
    <div class="tagline">Doctor records</div>
    <div class="field-group">
      <label class="field-label" for="passcode">Passcode</label>
      <input class="text-field" id="passcode" type="password" autocomplete="off" />
    </div>
    ${error ? `<div class="field-error">${esc(error)}</div>` : ""}
    <button class="btn-primary" id="login-btn">View records</button>
  `;
  const input = document.getElementById("passcode");
  const btn = document.getElementById("login-btn");
  input.focus();
  const submit = async () => {
    const code = input.value.trim();
    if (!code) return;
    btn.disabled = true;
    btn.textContent = "Checking…";
    const ok = await loadRecords(code);
    if (!ok) {
      btn.disabled = false;
      btn.textContent = "View records";
      renderLogin("Wrong passcode, or records aren't set up yet.");
    } else {
      sessionStorage.setItem(PASSCODE_KEY, code);
    }
  };
  btn.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
}

/** @returns {Promise<boolean>} whether the passcode worked and records rendered */
async function loadRecords(passcode) {
  let res;
  try {
    res = await fetch("/api/records", { headers: { "x-doctor-passcode": passcode } });
  } catch {
    return false;
  }
  if (!res.ok) return false;
  const body = await res.json().catch(() => null);
  if (!body?.ok) return false;
  renderRecords(body.records ?? []);
  return true;
}

function renderRecords(records) {
  root.innerHTML = `
    <div class="wordmark">Maata</div>
    <div class="tagline">${records.length} saved record${records.length === 1 ? "" : "s"}</div>
    <div class="records-list">
      ${records.length ? records.map(recordCardHtml).join("") : `<div class="doctor-note">No records saved yet.</div>`}
    </div>
    <button class="link-btn" id="logout-btn">Log out</button>
    <div class="doctor-note">
      Shared passcode only — not per-doctor login. See this file's own
      header comment before any real clinical use.
    </div>
  `;
  document.getElementById("logout-btn").addEventListener("click", () => {
    sessionStorage.removeItem(PASSCODE_KEY);
    renderLogin();
  });
}

function recordCardHtml(r) {
  const when = new Date(r.created_at).toLocaleString("en-IN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" });
  const medicines = (r.medicines ?? []).map((m) => m.gloss_en).filter(Boolean);
  const symptoms = (r.symptoms ?? []).map((s) => s.gloss_en).filter(Boolean);
  return `
    <div class="record-card">
      <div class="record-card__head">
        <span class="record-card__name">${esc(r.patient_name)}${r.patient_age ? `, ${esc(r.patient_age)}` : ""}</span>
        <span class="record-card__meta">${esc(when)}</span>
      </div>
      <div class="record-card__row">
        ${r.patient_id ? `Patient ID: ${esc(r.patient_id)} · ` : ""}${r.doctor_to_visit ? `To see: ${esc(r.doctor_to_visit)}` : "No doctor specified"}
      </div>
      ${r.danger_status === "emergency" ? `<div class="record-card__row record-card__danger">⚠ Danger sign flagged this session</div>` : ""}
      ${medicines.length ? `<div class="record-card__row"><b>Medicines:</b> ${esc(medicines.join("; "))}</div>` : ""}
      ${symptoms.length ? `<div class="record-card__row"><b>Symptoms:</b> ${esc(symptoms.join("; "))}</div>` : ""}
      ${r.demo_mode ? `<div class="record-card__row record-card__meta">(demo mode — scripted, not a real model call)</div>` : ""}
    </div>
  `;
}

boot();
