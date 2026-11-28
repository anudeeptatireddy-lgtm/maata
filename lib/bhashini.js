// lib/bhashini.js
//
// The genuinely FREE option: MeitY's government Bhashini/ULCA pipeline
// (bhashini.gov.in — a Government of India initiative). This is NOT
// "bhashini.ai" — an unrelated, unaffiliated PAID private company (its own
// site says so explicitly) that charges a ₹1,000/month minimum for any API
// key at all. An earlier pass at this file almost used that one by mistake
// because the two share a name; this file only ever talks to the free one.
//
// Credentials: register at bhashini.gov.in (or the ULCA/MeitY developer
// portal it points to) to get a `userID` + `ulcaApiKey` — free, no card.
// Set BHASHINI_USER_ID and BHASHINI_API_KEY in .env.
//
// Flow (ULCA's own two-step pattern — not invented here, taken from a
// working public ULCA client):
//   1. POST the config-discovery endpoint once, with your user/API key, to
//      learn which serviceId handles ASR/TTS for each language on your
//      pipeline, and get a short-lived `inferenceApiKey` to actually call
//      the model with.
//   2. POST the inference endpoint using that inferenceApiKey for every
//      real ASR/TTS call.
// Step 1's result is cached in memory for CACHE_TTL_MS, so a long demo
// session doesn't re-fetch it on every single turn.
//
// HONESTY NOTE, same spirit as the OpenRouter client's own doc comment:
// this is built from a real, working reference client, not guessed from
// nothing — but it has never been run against a real key in this
// environment (no credentials were available here to test with). The
// response-shape assertions below (`output[0].source` for ASR,
// `audio[0].audioContent` for TTS) match that reference client's own usage
// exactly; still, run this once against your own key before a real demo
// and check the actual response against what parseAsrText/parseTtsAudio
// expect — ULCA responses can vary by serviceId.

const PIPELINE_CONFIG_ENDPOINT = "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline";
const INFERENCE_ENDPOINT = "https://dhruva-api.bhashini.gov.in/services/inference/pipeline";
// MeitY's standard public pipeline id, used across the open ULCA client
// community (not a secret — it names which bundle of models to discover,
// not a credential).
const DEFAULT_PIPELINE_ID = "64392f96daac500b55c543cd";

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

let cachedConfig = null; // { at: number, data: ParsedPipeline }

/** @returns {boolean} true if BHASHINI_USER_ID and BHASHINI_API_KEY are both set. */
export function isConfigured(env = process.env) {
  return Boolean(env.BHASHINI_USER_ID && env.BHASHINI_API_KEY);
}

function parsePipelineConfig(config) {
  const inferenceApiKey = config?.pipelineInferenceAPIEndPoint?.inferenceApiKey?.value;
  if (!inferenceApiKey) {
    throw new Error("Bhashini pipeline config response had no pipelineInferenceAPIEndPoint.inferenceApiKey.value — check BHASHINI_USER_ID/BHASHINI_API_KEY.");
  }
  const data = { asr: {}, tts: {}, inferenceApiKey };
  for (const task of config?.pipelineResponseConfig ?? []) {
    if (task.taskType !== "asr" && task.taskType !== "tts") continue;
    for (const langConfig of task.config ?? []) {
      const lang = langConfig.language?.sourceLanguage;
      if (!lang) continue;
      data[task.taskType][lang] = data[task.taskType][lang] ?? [];
      data[task.taskType][lang].push({
        serviceId: langConfig.serviceId,
        supportedVoices: langConfig.supportedVoices ?? [],
      });
    }
  }
  return data;
}

/**
 * @param {{userId: string, apiKey: string, pipelineId?: string, fetchImpl?: typeof fetch, forceRefresh?: boolean}} opts
 */
async function getPipelineConfig({ userId, apiKey, pipelineId, fetchImpl = fetch, forceRefresh = false }) {
  if (!forceRefresh && cachedConfig && Date.now() - cachedConfig.at < CACHE_TTL_MS) {
    return cachedConfig.data;
  }
  const res = await fetchImpl(PIPELINE_CONFIG_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", userID: userId, ulcaApiKey: apiKey },
    body: JSON.stringify({
      pipelineTasks: [{ taskType: "asr" }, { taskType: "tts" }],
      pipelineRequestConfig: { pipelineId: pipelineId || DEFAULT_PIPELINE_ID },
    }),
  });
  if (!res.ok) throw new Error(`Bhashini pipeline config request failed: HTTP ${res.status}: ${await safeText(res)}`);
  const data = parsePipelineConfig(await res.json());
  cachedConfig = { at: Date.now(), data };
  return data;
}

/**
 * Transcribes audio via Bhashini ASR.
 * @param {{audioBase64: string, language: string, audioFormat?: string, samplingRate?: number, userId: string, apiKey: string, pipelineId?: string, fetchImpl?: typeof fetch}} opts
 * @returns {Promise<string>} the transcript.
 */
export async function bhashiniAsr({ audioBase64, language, audioFormat = "wav", samplingRate = 16000, userId, apiKey, pipelineId, fetchImpl = fetch }) {
  const pipeline = await getPipelineConfig({ userId, apiKey, pipelineId, fetchImpl });
  const serviceEntry = pipeline.asr[language]?.[0];
  if (!serviceEntry) {
    const available = Object.keys(pipeline.asr).join(", ") || "(none reported for this pipeline)";
    throw new Error(`Bhashini ASR has no service for language "${language}" on this pipeline. Available: ${available}`);
  }

  const payload = {
    pipelineTasks: [
      {
        taskType: "asr",
        config: { language: { sourceLanguage: language }, serviceId: serviceEntry.serviceId, audioFormat, samplingRate },
      },
    ],
    inputData: { audio: [{ audioContent: audioBase64 }] },
  };

  const res = await fetchImpl(INFERENCE_ENDPOINT, {
    method: "POST",
    headers: { Accept: "*/*", Authorization: pipeline.inferenceApiKey, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Bhashini ASR inference failed: HTTP ${res.status}: ${await safeText(res)}`);

  const data = await res.json();
  const transcript = data?.pipelineResponse?.[0]?.output?.[0]?.source;
  if (typeof transcript !== "string") {
    throw new Error(
      "Bhashini ASR response did not contain pipelineResponse[0].output[0].source — the real response shape may differ for this serviceId. Response: " +
        JSON.stringify(data).slice(0, 500)
    );
  }
  return transcript;
}

/**
 * Synthesizes speech via Bhashini TTS.
 * @param {{text: string, language: string, gender?: 'male'|'female', samplingRate?: number, userId: string, apiKey: string, pipelineId?: string, fetchImpl?: typeof fetch}} opts
 * @returns {Promise<{audioBase64: string, mimeType: string}>}
 */
export async function bhashiniTts({ text, language, gender = "female", samplingRate = 8000, userId, apiKey, pipelineId, fetchImpl = fetch }) {
  const pipeline = await getPipelineConfig({ userId, apiKey, pipelineId, fetchImpl });
  const serviceEntry = pipeline.tts[language]?.[0];
  if (!serviceEntry) {
    const available = Object.keys(pipeline.tts).join(", ") || "(none reported for this pipeline)";
    throw new Error(`Bhashini TTS has no service for language "${language}" on this pipeline. Available: ${available}`);
  }
  const effectiveGender = serviceEntry.supportedVoices.length && !serviceEntry.supportedVoices.includes(gender) ? serviceEntry.supportedVoices[0] : gender;

  const payload = {
    pipelineTasks: [
      {
        taskType: "tts",
        config: { language: { sourceLanguage: language }, serviceId: serviceEntry.serviceId, gender: effectiveGender, samplingRate },
      },
    ],
    inputData: { input: [{ source: text }] },
  };

  const res = await fetchImpl(INFERENCE_ENDPOINT, {
    method: "POST",
    headers: { Accept: "*/*", Authorization: pipeline.inferenceApiKey, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Bhashini TTS inference failed: HTTP ${res.status}: ${await safeText(res)}`);

  const data = await res.json();
  const audioBase64 = data?.pipelineResponse?.[0]?.audio?.[0]?.audioContent;
  if (typeof audioBase64 !== "string") {
    throw new Error(
      "Bhashini TTS response did not contain pipelineResponse[0].audio[0].audioContent — the real response shape may differ for this serviceId. Response: " +
        JSON.stringify(data).slice(0, 500)
    );
  }
  // ULCA TTS commonly returns WAV at the requested samplingRate; verify
  // against a real response and adjust if a given serviceId returns mp3.
  return { audioBase64, mimeType: "audio/wav" };
}

async function safeText(res) {
  try {
    return await res.text();
  } catch {
    return "<no body>";
  }
}

/** Test-only: clears the in-memory pipeline-config cache between test cases. */
export function _resetCacheForTests() {
  cachedConfig = null;
}
