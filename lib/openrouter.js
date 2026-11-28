// lib/openrouter.js
//
// Everything that talks to the model lives in this one file. One call per
// turn: transcription and extraction happen together, so there is no
// separate ASR stage to build, key, or pay for (per the PRD's architecture
// section).
//
// Request shape follows OpenRouter's documented chat-completions pattern:
// https://openrouter.ai/docs/guides/features/structured-outputs (strict
// json_schema response_format) and
// https://openrouter.ai/docs/guides/features/plugins/response-healing
// (`plugins: [{ id: "response-healing" }]`, which repairs JSON *syntax*,
// not schema conformance — schema/enum errors still have to be caught by
// lib/validate.js and retried here).
//
// The audio content part (`type: "input_audio"`, nested `input_audio: {data,
// format}`, base64, no data-URI prefix) matches OpenRouter's Responses-API
// example and OpenAI's own chat-completions audio-input shape, which
// OpenRouter's chat-completions docs say is a superset. Verify against
// OpenRouter's current docs before demo day if this 400s — see README.

import { validateExtraction } from "./validate.js";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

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
  const content = [{ type: "text", text: contextBlock }];

  if (input.audioBase64) {
    content.push({
      type: "input_audio",
      input_audio: { data: input.audioBase64, format: input.audioFormat ?? "wav" },
    });
  } else if (input.transcribedText) {
    content.push({ type: "text", text: `Speech-to-text transcript of what she said (no audio attached; transcribed by a separate ASR engine, may contain mis-hearings): ${input.transcribedText}` });
  } else if (input.typedText) {
    content.push({ type: "text", text: `She typed (text box fallback, no audio): ${input.typedText}` });
  }

  return [
    { role: "system", content: buildSystemPrompt(input.convState?.language) },
    { role: "user", content },
  ];
}

export function buildRequestBody({ model, messages, schema }) {
  return {
    model,
    messages,
    temperature: 0,
    response_format: { type: "json_schema", json_schema: { ...schema, strict: true } },
    plugins: [{ id: "response-healing" }],
  };
}

/**
 * One call + one retry, exactly as the PRD specifies: "On schema-validation
 * failure, retry once, then fall back to the text box." The retry is a
 * second, independent call (not a chat-history correction turn) — simpler,
 * and fast enough at temperature 0 for this use case.
 *
 * @param {{apiKey: string, model: string, schema: object, messages: any[], fetchImpl?: typeof fetch, timeoutMs?: number}} opts
 * @returns {Promise<{ok: true, data: object, raw: object, attempts: number, latencyMs: number} | {ok: false, error: string, attempts: number, latencyMs: number}>}
 */
export async function callExtract({ apiKey, model, schema, messages, fetchImpl = fetch, timeoutMs = 20000 }) {
  const started = Date.now();
  let lastError = "unknown error";

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetchImpl(OPENROUTER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "HTTP-Referer": "https://github.com/",
          "X-Title": "Maata — voice intake",
        },
        body: JSON.stringify(buildRequestBody({ model, messages, schema })),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        // Log the full upstream body server-side only — it can contain
        // vendor-specific detail (account/rate-limit info, request echoes)
        // that has no business reaching whoever is calling our /api/extract.
        console.error(`OpenRouter HTTP ${res.status}:`, await safeText(res));
        lastError = `upstream request failed (HTTP ${res.status})`;
        continue;
      }

      const raw = await res.json();
      const content = raw?.choices?.[0]?.message?.content;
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
