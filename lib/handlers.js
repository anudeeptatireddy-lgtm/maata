// lib/handlers.js
//
// The actual /api/* request logic (config, /api/health, /api/extract,
// /api/tts) — shared between server.js (the local zero-dependency dev
// server) and api/*.js (Vercel's serverless functions), so the two
// deployment targets can never drift into two different behaviors. Each
// caller supplies its own routing/method-checking; this file only does the
// request work.

import schema from "./schema.json" with { type: "json" };
import { buildMessages, callExtract } from "./gemini.js";
import { getDemoResponse } from "./demo-responses.js";
import { MAX_QUESTIONS } from "./state-machine.js";
import { bhashiniAsr, bhashiniTts, isConfigured as bhashiniConfigured } from "./bhashini.js";
import { mmsTts, SUPPORTED_LANGUAGES as MMS_LANGUAGES } from "./mms-tts.js";
import { sendJson, readJsonBody } from "./http-utils.js";
import { saveIntakeRecord, listIntakeRecords, ackAlert } from "./supabase.js";
import { signSaveToken, verifySaveToken } from "./save-token.js";
import { allow, clientIp } from "./rate-limit.js";
import { createHash, timingSafeEqual } from "node:crypto";

// Read fresh from process.env on every call rather than once at module load:
// identical cost either way (env vars don't change at runtime), but it's
// what makes this module safe to unit-test with different env combinations
// and keeps server.js and the Vercel functions from needing their own copy
// of this logic.
function config() {
  const API_KEY = process.env.GEMINI_API_KEY || "";
  const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  const FORCED_DEMO = String(process.env.DEMO_MODE || "").toLowerCase() === "true";
  const DEMO_MODE = FORCED_DEMO || !API_KEY;
  const STT_PROVIDER = (process.env.STT_PROVIDER || "gemini").toLowerCase();
  const TTS_PROVIDER = (process.env.TTS_PROVIDER || "browser").toLowerCase();
  const BHASHINI_USER_ID = process.env.BHASHINI_USER_ID || "";
  const BHASHINI_API_KEY = process.env.BHASHINI_API_KEY || "";
  const BHASHINI_PIPELINE_ID = process.env.BHASHINI_PIPELINE_ID || undefined;
  const BHASHINI_READY = bhashiniConfigured(process.env);
  const STT_USE_BHASHINI = STT_PROVIDER === "bhashini" && BHASHINI_READY;
  const TTS_USE_BHASHINI = TTS_PROVIDER === "bhashini" && BHASHINI_READY;
  // TTS_PROVIDER=mms spawns a local Python subprocess (lib/mms-tts.js) —
  // that only works on a real, long-lived machine (the local dev server),
  // never on Vercel's stateless serverless functions. Simply never setting
  // TTS_PROVIDER=mms in the Vercel project's env vars keeps this branch
  // dormant there; nothing else has to change for api/tts.js to be safe.
  const TTS_USE_MMS = TTS_PROVIDER === "mms";
  const SUPABASE_URL = process.env.SUPABASE_URL || "";
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
  const SUPABASE_READY = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
  // Realtime (visits/alerts) is a SEPARATE readiness flag from intake
  // storage above: it needs the anon/publishable key in the BROWSER (that
  // key is designed to be public — its security model is RLS, not secrecy
  // — unlike SUPABASE_SERVICE_ROLE_KEY, which must never reach the client).
  const REALTIME_READY = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
  const DOCTOR_PASSCODE = process.env.DOCTOR_PASSCODE || "";
  return {
    API_KEY, MODEL, DEMO_MODE, FORCED_DEMO,
    STT_PROVIDER, TTS_PROVIDER,
    BHASHINI_USER_ID, BHASHINI_API_KEY, BHASHINI_PIPELINE_ID, BHASHINI_READY,
    STT_USE_BHASHINI, TTS_USE_BHASHINI, TTS_USE_MMS,
    SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY, SUPABASE_READY, REALTIME_READY, DOCTOR_PASSCODE,
  };
}

export function getHealthPayload() {
  const c = config();
  return {
    ok: true,
    demoMode: c.DEMO_MODE,
    model: c.MODEL,
    maxQuestions: MAX_QUESTIONS,
    sttProvider: c.STT_USE_BHASHINI ? "bhashini" : "gemini",
    ttsProvider: c.TTS_USE_MMS ? "mms" : c.TTS_USE_BHASHINI ? "bhashini" : "browser",
    storageReady: c.SUPABASE_READY,
    // The anon key is intentionally public (its security is RLS, not
    // secrecy) — safe to hand to any browser that asks, same as it would be
    // hardcoded into any other Supabase web app's bundle.
    realtime: c.REALTIME_READY ? { supabaseUrl: c.SUPABASE_URL, supabaseAnonKey: c.SUPABASE_ANON_KEY } : null,
  };
}

// This endpoint, once a real GEMINI_API_KEY is configured, is a thin
// proxy to a paid model call — with no login and no per-user quota, these
// are the only things standing between a public deployment and someone
// scripting it into free, unbounded Gemini API spend. None of this is a
// substitute for real auth/rate-limiting if this ever needs to survive
// hostile traffic at scale; it just keeps a single request from being
// arbitrarily expensive. See README "Deploying" for the honest limits of
// this mitigation.
const MAX_EXTRACT_BODY_BYTES = 8 * 1024 * 1024; // ~8MB — generous for a few minutes of mono WAV, not for abuse
const MAX_TYPED_TEXT_CHARS = 2000;
const MAX_PRIOR_ITEMS = 20;
const MAX_PRIOR_ITEMS_JSON_CHARS = 20000;
const MAX_CORRECTION_TARGET_CHARS = 200;

export async function handleExtract(req, res) {
  const c = config();
  let payload;
  try {
    payload = await readJsonBody(req, MAX_EXTRACT_BODY_BYTES);
  } catch {
    return sendJson(res, 400, { ok: false, error: "invalid or oversized request body" });
  }

  const { phase, speaker, language, questionsAsked, priorItems, audioBase64, audioFormat, typedText, correctionTarget } = payload;

  if (!["danger", "interview", "correction"].includes(phase)) {
    return sendJson(res, 400, { ok: false, error: "phase must be 'danger', 'interview', or 'correction'" });
  }
  if (!["patient", "attendant"].includes(speaker)) {
    return sendJson(res, 400, { ok: false, error: "speaker must be 'patient' or 'attendant'" });
  }
  if (!audioBase64 && !typedText) {
    return sendJson(res, 400, { ok: false, error: "either audioBase64 or typedText is required" });
  }
  if (typedText != null && (typeof typedText !== "string" || typedText.length > MAX_TYPED_TEXT_CHARS)) {
    return sendJson(res, 400, { ok: false, error: `typedText must be a string of at most ${MAX_TYPED_TEXT_CHARS} characters` });
  }
  if (priorItems != null) {
    if (!Array.isArray(priorItems) || priorItems.length > MAX_PRIOR_ITEMS || JSON.stringify(priorItems).length > MAX_PRIOR_ITEMS_JSON_CHARS) {
      return sendJson(res, 400, { ok: false, error: "priorItems is too large" });
    }
  }
  if (correctionTarget != null && (typeof correctionTarget !== "string" || correctionTarget.length > MAX_CORRECTION_TARGET_CHARS)) {
    return sendJson(res, 400, { ok: false, error: "correctionTarget is too large" });
  }

  if (c.DEMO_MODE) {
    const started = Date.now();
    // small, honest, simulated think-time so the UI's listening/thinking
    // states are visibly exercised in demo mode too, instead of resolving instantly.
    await new Promise((r) => setTimeout(r, 450 + Math.random() * 350));
    const data = getDemoResponse({ phase, speaker, questionsAsked: questionsAsked ?? 0, language: language || "te" });
    return sendJson(res, 200, {
      ok: true, data, demo: true, attempts: 1, latencyMs: Date.now() - started, correctionTarget: correctionTarget ?? null,
      // Proof, for /api/save-record, that a real (if demo) extract round
      // trip happened — see lib/save-token.js. Omitted entirely when
      // storage isn't configured, since nothing will ever check it then.
      saveToken: c.SUPABASE_READY ? signSaveToken(c.SUPABASE_SERVICE_ROLE_KEY) : undefined,
    });
  }

  const convState = {
    speaker,
    language: language || "te",
    questionsAsked: questionsAsked ?? 0,
    maxQuestions: MAX_QUESTIONS,
    priorItems: priorItems ?? [],
    phase,
    correctionTarget: correctionTarget ?? null,
  };

  // STT_PROVIDER=bhashini: transcribe via Bhashini first, then send that
  // TEXT (never the audio) to Gemini for extraction — still one Gemini
  // call per turn, just fed a transcript instead of audio. A failure here
  // (unsupported language on this pipeline, network issue, bad shape — see
  // lib/bhashini.js's own honesty note) falls back to the normal path,
  // sending the original audio to Gemini directly, rather than failing the
  // whole turn over an optional provider swap.
  let effectiveAudioBase64 = audioBase64;
  let effectiveAudioFormat = audioFormat;
  let transcribedText;
  if (c.STT_USE_BHASHINI && audioBase64) {
    try {
      transcribedText = await bhashiniAsr({
        audioBase64,
        language: convState.language,
        audioFormat: audioFormat || "wav",
        userId: c.BHASHINI_USER_ID,
        apiKey: c.BHASHINI_API_KEY,
        pipelineId: c.BHASHINI_PIPELINE_ID,
      });
      effectiveAudioBase64 = undefined;
      effectiveAudioFormat = undefined;
    } catch (err) {
      console.error("Bhashini ASR failed, falling back to sending audio directly to the model:", err.message);
    }
  }

  const messages = buildMessages({ audioBase64: effectiveAudioBase64, audioFormat: effectiveAudioFormat, transcribedText, typedText, convState });
  const result = await callExtract({ apiKey: c.API_KEY, model: c.MODEL, schema, messages });

  if (!result.ok) {
    return sendJson(res, 502, { ok: false, error: result.error, attempts: result.attempts, latencyMs: result.latencyMs });
  }
  return sendJson(res, 200, {
    ok: true, data: result.data, demo: false, attempts: result.attempts, latencyMs: result.latencyMs, correctionTarget: correctionTarget ?? null,
    saveToken: c.SUPABASE_READY ? signSaveToken(c.SUPABASE_SERVICE_ROLE_KEY) : undefined,
  });
}

/** POST /api/tts — only meaningful when TTS_USE_BHASHINI or TTS_USE_MMS;
 * the frontend checks /api/health first and never calls this otherwise, so
 * a 404 here means it's genuinely not configured, not a transient failure. */
export async function handleTts(req, res) {
  const c = config();
  if (!c.TTS_USE_BHASHINI && !c.TTS_USE_MMS) {
    return sendJson(res, 404, { ok: false, error: "server-side TTS is not configured (TTS_PROVIDER must be 'bhashini' or 'mms')" });
  }
  let payload;
  try {
    payload = await readJsonBody(req, 64 * 1024);
  } catch {
    return sendJson(res, 400, { ok: false, error: "invalid request body" });
  }
  const { text, language, gender } = payload;
  if (!text || !language) {
    return sendJson(res, 400, { ok: false, error: "text and language are required" });
  }

  if (c.TTS_USE_MMS) {
    if (!MMS_LANGUAGES.includes(language)) {
      // Not an error — the frontend's own fallback ladder (speechSynthesis)
      // should get a chance, same as "not configured at all" would.
      return sendJson(res, 404, { ok: false, error: `MMS-TTS has no model for language "${language}"` });
    }
    try {
      const result = await mmsTts({ text, language });
      return sendJson(res, 200, { ok: true, audioBase64: result.audioBase64, mimeType: result.mimeType });
    } catch (err) {
      console.error("MMS-TTS failed:", err.message);
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  try {
    const result = await bhashiniTts({
      text,
      language,
      gender: gender === "male" ? "male" : "female",
      userId: c.BHASHINI_USER_ID,
      apiKey: c.BHASHINI_API_KEY,
      pipelineId: c.BHASHINI_PIPELINE_ID,
    });
    return sendJson(res, 200, { ok: true, audioBase64: result.audioBase64, mimeType: result.mimeType });
  } catch (err) {
    console.error("Bhashini TTS failed:", err.message);
    return sendJson(res, 502, { ok: false, error: err.message });
  }
}

const MAX_SHORT_FIELD_CHARS = 200; // name / age / patient ID / doctor-to-visit — all short, structured fields
const MAX_RECORD_JSON_CHARS = 20000; // the whole payload, including medicines/symptoms/etc arrays
const MAX_ARRAY_ITEMS = 20; // medicines / symptoms / skipped / unclear — matches MAX_PRIOR_ITEMS above
const ALLOWED_LANGUAGES = ["te", "hi", "mr", "en"]; // matches lib/schema.json's language enum
const ALLOWED_DANGER_STATUSES = ["clear", "reask", "emergency"];
const SAVE_RATE_LIMIT = { max: 10, windowMs: 10 * 60 * 1000 }; // per IP — see lib/rate-limit.js's own honesty note

function isPlainObjectArray(value, maxItems) {
  return Array.isArray(value) && value.length <= maxItems && value.every((it) => it != null && typeof it === "object" && !Array.isArray(it));
}

/** POST /api/save-record — writes one completed intake to Supabase, once,
 * when the doctor card is generated. Only meaningful when Supabase is
 * configured; the frontend checks /api/health's `storageReady` first and
 * skips the call entirely otherwise, so this never blocks the actual
 * intake flow on a missing database.
 *
 * Requires a `proofToken` minted by a real /api/extract call (see
 * lib/save-token.js) — this is a real, meaningful floor against casual
 * spam, but it is NOT full authentication: it cannot verify the record's
 * *content* is genuine, only that the caller completed at least one
 * correctly-shaped, already rate-limited/size-capped extract round trip
 * first. Real protection against a determined, scripted attacker needs
 * signed-in patients/devices — out of scope for this hackathon build;
 * flagged here rather than silently left as a wide-open write endpoint. */
export async function handleSaveRecord(req, res) {
  const c = config();
  if (!c.SUPABASE_READY) {
    return sendJson(res, 404, { ok: false, error: "storage is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)" });
  }
  if (!allow(`save-record:${clientIp(req)}`, SAVE_RATE_LIMIT)) {
    return sendJson(res, 429, { ok: false, error: "too many saves from this connection — please wait a bit" });
  }
  let payload;
  try {
    payload = await readJsonBody(req, 256 * 1024);
  } catch {
    return sendJson(res, 400, { ok: false, error: "invalid or oversized request body" });
  }
  if (JSON.stringify(payload ?? {}).length > MAX_RECORD_JSON_CHARS) {
    return sendJson(res, 400, { ok: false, error: "record is too large" });
  }

  const {
    patientName, patientAge, patientId, doctorToVisit,
    language, speaker, dangerStatus, transcript,
    medicines, symptoms, skipped, unclear,
    proofToken,
  } = payload ?? {};

  if (!verifySaveToken(proofToken, c.SUPABASE_SERVICE_ROLE_KEY)) {
    return sendJson(res, 401, { ok: false, error: "missing or expired proof of a real intake session" });
  }
  if (typeof patientName !== "string" || !patientName.trim()) {
    return sendJson(res, 400, { ok: false, error: "patientName is required" });
  }
  for (const [key, value] of Object.entries({ patientName, patientAge, patientId, doctorToVisit })) {
    if (value != null && (typeof value !== "string" || value.length > MAX_SHORT_FIELD_CHARS)) {
      return sendJson(res, 400, { ok: false, error: `${key} must be a string of at most ${MAX_SHORT_FIELD_CHARS} characters` });
    }
  }
  if (!["patient", "attendant"].includes(speaker)) {
    return sendJson(res, 400, { ok: false, error: "speaker must be 'patient' or 'attendant'" });
  }
  if (language != null && !ALLOWED_LANGUAGES.includes(language)) {
    return sendJson(res, 400, { ok: false, error: `language must be one of ${ALLOWED_LANGUAGES.join(", ")}` });
  }
  if (dangerStatus != null && !ALLOWED_DANGER_STATUSES.includes(dangerStatus)) {
    return sendJson(res, 400, { ok: false, error: `dangerStatus must be one of ${ALLOWED_DANGER_STATUSES.join(", ")}` });
  }
  if (transcript != null && (typeof transcript !== "string" || transcript.length > MAX_PRIOR_ITEMS_JSON_CHARS)) {
    return sendJson(res, 400, { ok: false, error: "transcript is too large" });
  }
  for (const [key, value] of Object.entries({ medicines, symptoms })) {
    if (value != null && !isPlainObjectArray(value, MAX_ARRAY_ITEMS)) {
      return sendJson(res, 400, { ok: false, error: `${key} must be an array of at most ${MAX_ARRAY_ITEMS} objects` });
    }
  }
  for (const [key, value] of Object.entries({ skipped, unclear })) {
    if (value != null && (!Array.isArray(value) || value.length > MAX_ARRAY_ITEMS || !value.every((it) => typeof it === "string"))) {
      return sendJson(res, 400, { ok: false, error: `${key} must be an array of at most ${MAX_ARRAY_ITEMS} strings` });
    }
  }

  try {
    const row = await saveIntakeRecord({
      url: c.SUPABASE_URL,
      serviceRoleKey: c.SUPABASE_SERVICE_ROLE_KEY,
      record: {
        patient_name: patientName.trim(),
        patient_age: patientAge || null,
        patient_id: patientId || null,
        doctor_to_visit: doctorToVisit || null,
        language: language || "te",
        speaker,
        demo_mode: c.DEMO_MODE,
        danger_status: dangerStatus || null,
        transcript: transcript || null,
        medicines: medicines ?? [],
        symptoms: symptoms ?? [],
        skipped: skipped ?? [],
        unclear: unclear ?? [],
      },
    });
    return sendJson(res, 200, { ok: true, id: row.id });
  } catch (err) {
    console.error("Supabase save failed:", err.message);
    return sendJson(res, 502, { ok: false, error: "could not save this record" });
  }
}

const MIN_PASSCODE_CHARS = 8;
const PASSCODE_RATE_LIMIT = { max: 8, windowMs: 5 * 60 * 1000 }; // per IP, counts EVERY attempt (right or wrong)

function passcodeMatches(supplied, expected) {
  if (typeof supplied !== "string") return false;
  // Hash both sides to a fixed-length digest first: comparing the raw
  // strings (even with timingSafeEqual) leaks the correct length via an
  // early return on a mismatched buffer size, before any byte is compared.
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** GET /api/records — the doctor-facing records list. Gated by a shared
 * passcode (`x-doctor-passcode` header checked against DOCTOR_PASSCODE) —
 * this is NOT real authentication, just a deterrent against casual
 * discovery on a public URL with no login system. See README "Doctor
 * records view" for the honest limits of this and what real auth would
 * need instead. */
export async function handleListRecords(req, res) {
  const c = config();
  if (!c.SUPABASE_READY) {
    return sendJson(res, 404, { ok: false, error: "storage is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)" });
  }
  if (!c.DOCTOR_PASSCODE) {
    // Fail closed: with no passcode configured at all, there is nothing to
    // check the caller's header against, so refuse rather than serve the
    // list to anyone who asks.
    return sendJson(res, 403, { ok: false, error: "doctor records view is not configured (DOCTOR_PASSCODE missing)" });
  }
  if (c.DOCTOR_PASSCODE.length < MIN_PASSCODE_CHARS) {
    return sendJson(res, 403, { ok: false, error: `DOCTOR_PASSCODE must be at least ${MIN_PASSCODE_CHARS} characters — set a longer one` });
  }
  // Counts against the limit on every attempt, right or wrong, BEFORE
  // checking the passcode — a brute-force loop burns its budget just as
  // fast as a careful one.
  if (!allow(`records-auth:${clientIp(req)}`, PASSCODE_RATE_LIMIT)) {
    return sendJson(res, 429, { ok: false, error: "too many attempts from this connection — please wait a bit" });
  }
  if (!passcodeMatches(req.headers["x-doctor-passcode"], c.DOCTOR_PASSCODE)) {
    return sendJson(res, 401, { ok: false, error: "wrong passcode" });
  }

  try {
    const rows = await listIntakeRecords({ url: c.SUPABASE_URL, serviceRoleKey: c.SUPABASE_SERVICE_ROLE_KEY });
    return sendJson(res, 200, { ok: true, records: rows });
  } catch (err) {
    console.error("Supabase list failed:", err.message);
    return sendJson(res, 502, { ok: false, error: "could not load records" });
  }
}

/** POST /api/ack-alert — the ONLY way an alert can be acknowledged.
 * `alerts` RLS denies anon UPDATE entirely (see the Supabase migration) —
 * specifically so a nurse-board acknowledgment can't be forged from the
 * browser with the anon key, which would be a patient-safety issue (a
 * spoofed ack on a real danger alert could make it look handled when it
 * wasn't). Gated by the same shared passcode as the doctor records view
 * (DOCTOR_PASSCODE) — one shared staff passcode for both views in this
 * demo; see README for the honest limits of a shared passcode vs real
 * per-user auth. */
export async function handleAckAlert(req, res) {
  const c = config();
  if (!c.SUPABASE_READY) {
    return sendJson(res, 404, { ok: false, error: "storage is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)" });
  }
  if (!c.DOCTOR_PASSCODE || c.DOCTOR_PASSCODE.length < MIN_PASSCODE_CHARS) {
    return sendJson(res, 403, { ok: false, error: "nurse board is not configured (DOCTOR_PASSCODE missing or too short)" });
  }
  if (!allow(`ack-alert-auth:${clientIp(req)}`, PASSCODE_RATE_LIMIT)) {
    return sendJson(res, 429, { ok: false, error: "too many attempts from this connection — please wait a bit" });
  }
  if (!passcodeMatches(req.headers["x-doctor-passcode"], c.DOCTOR_PASSCODE)) {
    return sendJson(res, 401, { ok: false, error: "wrong passcode" });
  }

  let payload;
  try {
    payload = await readJsonBody(req, 4 * 1024);
  } catch {
    return sendJson(res, 400, { ok: false, error: "invalid request body" });
  }
  const alertId = payload?.alertId;
  if (typeof alertId !== "string" || !alertId) {
    return sendJson(res, 400, { ok: false, error: "alertId is required" });
  }

  try {
    await ackAlert({ url: c.SUPABASE_URL, serviceRoleKey: c.SUPABASE_SERVICE_ROLE_KEY, alertId });
    return sendJson(res, 200, { ok: true });
  } catch (err) {
    console.error("Alert ack failed:", err.message);
    return sendJson(res, 502, { ok: false, error: "could not acknowledge this alert" });
  }
}
