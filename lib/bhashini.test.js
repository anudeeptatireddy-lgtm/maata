// lib/bhashini.test.js
//
// No real credentials exist in this environment, so these tests inject a
// fake `fetch` and verify the LOGIC: the right requests get built, the
// config gets cached and reused, an unsupported language fails clearly, and
// the real reference response shapes get parsed correctly. They cannot
// verify that Bhashini's live API actually matches that shape — see the
// honesty note at the top of lib/bhashini.js.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { bhashiniAsr, bhashiniTts, isConfigured, _resetCacheForTests } from "./bhashini.js";

const FAKE_INFERENCE_KEY = "fake-inference-key";

function fakePipelineConfigResponse() {
  return {
    pipelineInferenceAPIEndPoint: { inferenceApiKey: { value: FAKE_INFERENCE_KEY } },
    pipelineResponseConfig: [
      {
        taskType: "asr",
        config: [{ language: { sourceLanguage: "te" }, serviceId: "asr-te-service" }, { language: { sourceLanguage: "hi" }, serviceId: "asr-hi-service" }],
      },
      {
        taskType: "tts",
        config: [{ language: { sourceLanguage: "hi" }, serviceId: "tts-hi-service", supportedVoices: ["male", "female"] }],
      },
    ],
  };
}

function jsonResponse(body, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

beforeEach(() => _resetCacheForTests());

test("isConfigured requires both env vars", () => {
  assert.equal(isConfigured({}), false);
  assert.equal(isConfigured({ BHASHINI_USER_ID: "u" }), false);
  assert.equal(isConfigured({ BHASHINI_API_KEY: "k" }), false);
  assert.equal(isConfigured({ BHASHINI_USER_ID: "u", BHASHINI_API_KEY: "k" }), true);
});

test("bhashiniAsr sends the discovered serviceId and inferenceApiKey, and parses output[0].source", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
    if (url.includes("getModelsPipeline")) return jsonResponse(fakePipelineConfigResponse());
    return jsonResponse({ pipelineResponse: [{ output: [{ source: "షుగర్ మాత్రలు" }] }] });
  };

  const transcript = await bhashiniAsr({ audioBase64: "QUJD", language: "te", userId: "u", apiKey: "k", fetchImpl });
  assert.equal(transcript, "షుగర్ మాత్రలు");

  assert.equal(calls.length, 2, "config discovery, then one inference call");
  assert.equal(calls[0].opts.headers.userID, "u");
  assert.equal(calls[0].opts.headers.ulcaApiKey, "k");
  assert.equal(calls[1].opts.headers.Authorization, FAKE_INFERENCE_KEY);
  assert.equal(calls[1].body.pipelineTasks[0].config.serviceId, "asr-te-service");
  assert.equal(calls[1].body.inputData.audio[0].audioContent, "QUJD");
});

test("bhashiniAsr fails clearly, naming available languages, when the pipeline has none for the requested one", async () => {
  const fetchImpl = async (url) => (url.includes("getModelsPipeline") ? jsonResponse(fakePipelineConfigResponse()) : jsonResponse({}));
  await assert.rejects(
    () => bhashiniAsr({ audioBase64: "QUJD", language: "mr", userId: "u", apiKey: "k", fetchImpl }),
    (err) => {
      assert.match(err.message, /no service for language "mr"/);
      assert.match(err.message, /te, hi/);
      return true;
    }
  );
});

test("bhashiniAsr raises a clear error when the response doesn't match the expected shape", async () => {
  const fetchImpl = async (url) =>
    url.includes("getModelsPipeline") ? jsonResponse(fakePipelineConfigResponse()) : jsonResponse({ someOtherShape: true });
  await assert.rejects(
    () => bhashiniAsr({ audioBase64: "QUJD", language: "te", userId: "u", apiKey: "k", fetchImpl }),
    /did not contain pipelineResponse\[0\]\.output\[0\]\.source/
  );
});

test("the pipeline config is fetched once and reused across multiple ASR/TTS calls", async () => {
  let configFetches = 0;
  const fetchImpl = async (url) => {
    if (url.includes("getModelsPipeline")) {
      configFetches++;
      return jsonResponse(fakePipelineConfigResponse());
    }
    return jsonResponse({ pipelineResponse: [{ output: [{ source: "x" }], audio: [{ audioContent: "YQ==" }] }] });
  };

  await bhashiniAsr({ audioBase64: "QQ==", language: "te", userId: "u", apiKey: "k", fetchImpl });
  await bhashiniAsr({ audioBase64: "QQ==", language: "hi", userId: "u", apiKey: "k", fetchImpl });
  await bhashiniTts({ text: "नमस्ते", language: "hi", userId: "u", apiKey: "k", fetchImpl });

  assert.equal(configFetches, 1, "three calls, one config discovery");
});

test("bhashiniTts falls back to a supported gender when the requested one is unavailable, and parses audio[0].audioContent", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(opts.body ? JSON.parse(opts.body) : null);
    if (url.includes("getModelsPipeline")) return jsonResponse(fakePipelineConfigResponse());
    return jsonResponse({ pipelineResponse: [{ audio: [{ audioContent: "ZmFrZS13YXYtYnl0ZXM=" }] }] });
  };

  const result = await bhashiniTts({ text: "नमस्ते", language: "hi", gender: "unisex", userId: "u", apiKey: "k", fetchImpl });
  assert.equal(result.audioBase64, "ZmFrZS13YXYtYnl0ZXM=");
  assert.equal(result.mimeType, "audio/wav");
  assert.equal(calls[1].pipelineTasks[0].config.gender, "male", "an unsupported gender falls back to the pipeline's first supported voice");
});

test("bhashiniTts fails clearly when the language has no TTS service on this pipeline", async () => {
  const fetchImpl = async (url) => (url.includes("getModelsPipeline") ? jsonResponse(fakePipelineConfigResponse()) : jsonResponse({}));
  await assert.rejects(
    () => bhashiniTts({ text: "హలో", language: "te", userId: "u", apiKey: "k", fetchImpl }),
    /no TTS? service for language "te"|TTS has no service for language "te"/
  );
});

test("a non-OK config response raises a clear error naming the credentials to check", async () => {
  const fetchImpl = async () => jsonResponse({ error: "unauthorized" }, false, 401);
  await assert.rejects(
    () => bhashiniAsr({ audioBase64: "QQ==", language: "te", userId: "bad", apiKey: "bad", fetchImpl }),
    /pipeline config request failed: HTTP 401/
  );
});
