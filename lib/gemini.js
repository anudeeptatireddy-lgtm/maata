// lib/gemini.js
//
// Everything that talks to the model lives in this one file. One call per
// turn: transcription and extraction happen together, so there is no
// separate ASR stage to build, key, or pay for (per the PRD's architecture
// section).
//
// This talks to Google's Gemini API DIRECTLY (generativelanguage.googleapis.com),
// not through OpenRouter. An earlier version of this file called OpenRouter
// instead — switched because the only API key available for this deployment
// is a Google AI Studio / Gemini key, which OpenRouter's API will not accept
// (different service, different auth shape). If you have an OpenRouter key
// instead, see this file's git history for the OpenRouter-based version.
//
// Request shape follows Google's documented `generateContent` REST endpoint:
// https://ai.google.dev/api/generate-content — `contents` (role + parts),
// `systemInstruction`, and `generationConfig.{responseMimeType,responseSchema}`
// for strict JSON output. Audio goes in as an `inlineData` part (base64, no
// data-URI prefix) per https://ai.google.dev/gemini-api/docs/audio.
//
// HONESTY NOTE: this integration has NOT been run against a real Gemini key
// in this environment (none was available to test with while writing it).
// `responseSchema`'s exact accepted shape (type casing, how "nullable" is
// expressed, whether `additionalProperties` is rejected) could not be fully
// confirmed from current docs either — see `toGeminiSchema` below for the
// conservative conversion this uses, and the schema text is ALSO embedded
// directly in the prompt as a second line of defense in case
// `responseSchema` is ignored or rejected outright. Run this once against a
// real key and check the actual response shape in server logs before a
// real demo; adjust `toGeminiSchema`/the endpoint/model name here if it 400s.

import { validateExtraction } from "./validate.js";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

// code -> the name to use in the system prompt's own sentence. Keep this in
// sync with the `code` field of every packs/<code>.json and with
// lib/schema.json's `language` enum (te|mr|hi|en) — all three must agree.
const LANGUAGE_NAMES = { te: "Telugu", hi: "Hindi", mr: "Marathi", en: "English" };

/**
 * @param {string} [languageCode] - a packs/<code>.json `code`, e.g. "te". The
 *   prompt still works, generically, with no code at all — callers that
 *   haven't wired a language through (older call sites, tests) keep working.
 */
export function buildSystemPrompt(languageCode) {
  const languageName = LANGUAGE_NAMES[languageCode] ?? "the patient's own language";
  // Don't tell the model "Hindi, with Hindi ... mixed in" when Hindi itself
  // is the primary language — English stays, since that mix is near-universal.
  const secondaryMix = languageCode === "hi" ? "English" : "Hindi and English";
  return [
    `You transcribe and extract structured intake data from speaker-tagged,`,
    `code-mixed speech (${languageName}, with ${secondaryMix} words often`,
    `mixed in), spoken by an older outpatient and sometimes an attendant with her.`,
    "",
    "Return ONLY JSON matching the given schema. No prose, no markdown fences.",
    "",
    "Rules, none of which you may break:",
    "1. Keep her words in her own script in *_her / her_words fields. Write a",
    "   literal English gloss in the matching *_en / gloss_en field.",
    "2. NEVER name a drug, condition, test, or specialist she did not name",
    "   herself. If she describes a medicine without naming it (e.g. \"the big",
    "   tablet\"), the gloss must describe it the same way and end with",
    "   '(not named)'. Do not infer the molecule from the symptom.",
    "3. NEVER diagnose. NEVER suggest a condition, medicine, test, or",
    "   specialist. There is no field for any of that in the schema, and none",
    "   should be implied in your wording either.",
    "4. If the patient and attendant disagree, or she contradicts herself,",
    "   record it in `unclear` with who said what. Do not decide who is right.",
    "5. If she refuses to answer or says she doesn't know, record the item in",
    "   `skipped`. Do not re-ask it yourself — `next_question` must move on.",
    "6. Set `garbled: true` if the audio was silent, meaningless, or not",
    "   speech. When garbled, still return valid (empty) medicines/symptoms.",
    "7. Set `next_question` to null once you have status AND a duration for",
    "   everything she has raised so far, or once four questions have already",
    "   been asked (check the conversation-state block in the user message).",
    "   Otherwise, WRITE the actual next question yourself, in natural",
    `   ${languageName}, in \`next_question.text\` — do not template it. Match`,
    "   the `language` field in your response to the language she is actually",
    "   speaking, which may differ from the language named above if she",
    "   code-switches heavily.",
    "8. She is older, may be anxious, and may never have spoken to a phone",
    "   before. `next_question.text` must sound like a calm, unhurried person",
    "   talking with her, not a form reading out its next field. Concretely:",
    "   - Briefly acknowledge what she just said before asking the next thing",
    "     (\"<her medicine/symptom>, understood — ...\"), in her own language, in",
    "     a few words, never a generic filler repeated every turn.",
    "   - Ask ONE clear, concrete, specific thing at a time — a duration, a",
    "     status, a detail about one item she already raised — never a vague",
    "     or compound question (\"anything else?\", \"tell me more\") and never",
    "     two questions joined with 'and'.",
    "   - Warmth is in tone and acknowledgment, not extra words: keep the",
    "     question itself as short as Q1 was. This is still a 15-second-card",
    "     tool, not a conversation for its own sake.",
    "   - Never sound surprised, worried, or urgent in this field, whatever she",
    "     said — any real danger sign is for the deterministic check elsewhere",
    "     to act on, not for you to react to here.",
    "9. Set `confidence: \"high\"` on an item ONLY when her_words, status, and",
    "   since/duration were all clearly, unambiguously spoken — no code-switch",
    "   garble, no guessing, no inferring a detail she didn't actually say.",
    "   Otherwise set `confidence: \"low\"`. This is read back to her",
    "   differently (a quick one-breath confirmation for high confidence vs.",
    "   an explicit yes/no wait for low) — when genuinely unsure, choose low;",
    "   the cost of an extra confirmation is far smaller than a wrong item",
    "   sailing through unchecked.",
  ].join("\n");
}

/**
 * @param {{
 *   speaker: 'patient'|'attendant',
 *   language: string,
 *   questionsAsked: number,
 *   maxQuestions: number,
 *   priorItems: Array<{kind: string, her_words?: string, status?: string}>,
 * }} convState
 */
function buildStateContext(convState) {
  const base = {
    speaker_tag_for_this_turn: convState.speaker,
    language: convState.language,
    questions_asked_so_far: convState.questionsAsked,
    max_questions: convState.maxQuestions,
    already_recorded: (convState.priorItems ?? []).map((it) => ({
      kind: it.kind,
      her_words: it.her_words,
      status: it.status,
    })),
  };
  if (convState.phase === "correction" && convState.correctionTarget) {
    base.instruction =
      "This is a CORRECTION turn: she is correcting exactly one item she already said, named below. " +
      "Return ONLY that one corrected item, in the matching array (medicines or symptoms) as the single " +
      "element, with the other array empty, and next_question null. Do not re-extract anything else.";
    base.correction_target = convState.correctionTarget;
  }
  return JSON.stringify(base, null, 2);
}

/**
 * Builds the Gemini-native `{systemInstruction, contents}` pair for one
 * turn. `callExtract` adds `generationConfig` (which needs `schema`, not
 * available here) before sending.
 *
 * @param {{audioBase64?: string, audioFormat?: string, typedText?: string, transcribedText?: string, convState: object}} input
 *   Exactly one of audioBase64 / typedText / transcribedText is expected.
 *   `typedText` is what SHE typed in the text-box fallback — framed to the
 *   model as exactly that. `transcribedText` is what an external ASR engine
 *   (Bhashini, when STT_PROVIDER=bhashini) heard from her actual speech —
 *   framed as a transcript, not a typed answer, since those two carry
 *   different reliability signals (a transcript can mis-hear; typed text
 *   can't) that are worth keeping distinct in the prompt.
 */
export function buildMessages(input) {
  const contextBlock = `Conversation state so far:\n${buildStateContext(input.convState)}`;
  const parts = [{ text: contextBlock }];

  if (input.audioBase64) {
    parts.push({
      inlineData: { mimeType: audioMimeType(input.audioFormat), data: input.audioBase64 },
    });
  } else if (input.transcribedText) {
    parts.push({ text: `Speech-to-text transcript of what she said (no audio attached; transcribed by a separate ASR engine, may contain mis-hearings): ${input.transcribedText}` });
  } else if (input.typedText) {
    parts.push({ text: `She typed (text box fallback, no audio): ${input.typedText}` });
  }

  return {
    systemInstruction: { parts: [{ text: buildSystemPrompt(input.convState?.language) }] },
    contents: [{ role: "user", parts }],
  };
}

function audioMimeType(format) {
  const f = (format ?? "wav").toLowerCase();
  // Gemini wants a real MIME type, not a bare extension.
  const known = { wav: "audio/wav", mp3: "audio/mp3", webm: "audio/webm", ogg: "audio/ogg" };
  return known[f] ?? "audio/wav";
}

/** Strips/converts our schema.json into the subset Gemini's `responseSchema`
 * accepts: no `additionalProperties` (not part of its schema dialect — left
 * in, it risks a 400), and `"type": [X, "null"]` becomes `{type: X, nullable:
 * true}` (Gemini expresses optionality via `nullable`, not a JSON Schema
 * union type). Recursive and generic, so it never drifts out of sync with
 * schema.json by hand. */
function toGeminiSchema(node) {
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  if (node && typeof node === "object") {
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "additionalProperties") continue;
      if (key === "type" && Array.isArray(value)) {
        const nonNull = value.filter((t) => t !== "null");
        out.type = nonNull[0];
        if (value.includes("null")) out.nullable = true;
        continue;
      }
      out[key] = toGeminiSchema(value);
    }
    return out;
  }
  return node;
}

/**
 * One call + one retry, exactly as the PRD specifies: "On schema-validation
 * failure, retry once, then fall back to the text box." The retry is a
 * second, independent call (not a chat-history correction turn) — simpler,
 * and fast enough at temperature 0 for this use case.
 *
 * @param {{apiKey: string, model: string, schema: object, messages: {systemInstruction: object, contents: object[]}, fetchImpl?: typeof fetch, timeoutMs?: number}} opts
 * @returns {Promise<{ok: true, data: object, raw: object, attempts: number, latencyMs: number} | {ok: false, error: string, attempts: number, latencyMs: number}>}
 */
export async function callExtract({ apiKey, model, schema, messages, fetchImpl = fetch, timeoutMs = 20000 }) {
  const started = Date.now();
  let lastError = "unknown error";

  // Belt-and-suspenders: the schema also goes to Gemini structurally via
  // `generationConfig.responseSchema`, but since that field's exact accepted
  // shape couldn't be fully confirmed against live docs while writing this
  // (see the file-level honesty note), the raw schema JSON is ALSO embedded
  // as plain text in the system instruction — so a rejected/ignored
  // `responseSchema` still leaves the model with real instructions to follow,
  // and `validateExtraction` below is still the actual enforcement either way.
  const systemInstruction = {
    parts: [
      ...messages.systemInstruction.parts,
      { text: `The required JSON schema, exactly:\n${JSON.stringify(schema.schema ?? schema, null, 2)}` },
    ],
  };
  const geminiSchema = toGeminiSchema(schema.schema ?? schema);
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction,
          contents: messages.contents,
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
            responseSchema: geminiSchema,
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        // Log the full upstream body server-side only — it can contain
        // vendor-specific detail (account/key info, request echoes) that has
        // no business reaching whoever is calling our /api/extract.
        console.error(`Gemini HTTP ${res.status}:`, await safeText(res));
        lastError = `upstream request failed (HTTP ${res.status})`;
        // 429/503 are transient (rate limit / momentary overload per
        // Google's own error text) — give the retry a real chance instead
        // of hammering the same spike immediately.
        if ((res.status === 503 || res.status === 429) && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        continue;
      }

      const raw = await res.json();
      if (raw?.promptFeedback?.blockReason) {
        lastError = `model declined to respond (${raw.promptFeedback.blockReason})`;
        continue;
      }
      const content = raw?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!content) {
        lastError = "empty response from model";
        continue;
      }

      let data;
      try {
        data = typeof content === "string" ? JSON.parse(content) : content;
      } catch {
        lastError = "model did not return valid JSON";
        continue;
      }

      const validation = validateExtraction(data, schema);
      if (!validation.valid) {
        lastError = `schema validation failed: ${validation.errors.join("; ")}`;
        continue;
      }

      return { ok: true, data, raw, attempts: attempt, latencyMs: Date.now() - started };
    } catch (err) {
      lastError = err?.name === "AbortError" ? "request timed out" : String(err?.message ?? err);
    }
  }

  return { ok: false, error: lastError, attempts: 2, latencyMs: Date.now() - started };
}

async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return "<no body>";
  }
}
