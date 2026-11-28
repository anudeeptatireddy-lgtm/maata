// lib/handlers.js
//
// The actual /api/* request logic (config, /api/health, /api/extract,
// /api/tts) — shared between server.js (the local zero-dependency dev
// server) and api/*.js (Vercel's serverless functions), so the two
// deployment targets can never drift into two different behaviors. Each
// caller supplies its own routing/method-checking; this file only does the
// request work.

import schema from "./schema.json" with { type: "json" };
import { buildMessages, callExtract } from "./openrouter.js";
import { getDemoResponse } from "./demo-responses.js";
import { MAX_QUESTIONS } from "./state-machine.js";
import { bhashiniAsr, bhashiniTts, isConfigured as bhashiniConfigured } from "./bhashini.js";
import { mmsTts, SUPPORTED_LANGUAGES as MMS_LANGUAGES } from "./mms-tts.js";
import { sendJson, readJsonBody } from "./http-utils.js";

// Read fresh from process.env on every call rather than once at module load:
// identical cost either way (env vars don't change at runtime), but it's
// what makes this module safe to unit-test with different env combinations
// and keeps server.js and the Vercel functions from needing their own copy
// of this logic.
function config() {
  const API_KEY = process.env.OPENROUTER_API_KEY || "";
  const MODEL = process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash";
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
  return {
    API_KEY, MODEL, DEMO_MODE, FORCED_DEMO,
    STT_PROVIDER, TTS_PROVIDER,
    BHASHINI_USER_ID, BHASHINI_API_KEY, BHASHINI_PIPELINE_ID, BHASHINI_READY,
    STT_USE_BHASHINI, TTS_USE_BHASHINI, TTS_USE_MMS,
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
  };
}

// This endpoint, once a real OPENROUTER_API_KEY is configured, is a thin
// proxy to a paid model call — with no login and no per-user quota, these
// are the only things standing between a public deployment and someone
// scripting it into free, unbounded OpenRouter spend. None of this is a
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
    return sendJson(res, 200, { ok: true, data, demo: true, attempts: 1, latencyMs: Date.now() - started, correctionTarget: correctionTarget ?? null });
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
  return sendJson(res, 200, { ok: true, data: result.data, demo: false, attempts: result.attempts, latencyMs: result.latencyMs, correctionTarget: correctionTarget ?? null });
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
