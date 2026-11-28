#!/usr/bin/env node
// evals/run-eval.js — `npm run eval`
//
// Two modes, auto-detected, both printing the same metrics table from the
// PRD's "Eval harness" section:
//
//   OFFLINE (no OPENROUTER_API_KEY): every fixture's deterministic danger
//   check runs for real, with no network. That's the safety-critical number
//   (danger-sign recall) and it is always real, in every mode, for every
//   clone. Extraction-quality metrics (schema validity, first-pass item
//   correctness, latency) are reported as "not applicable" rather than
//   faked, because there is no model call to measure.
//
//   LIVE (OPENROUTER_API_KEY set): each fixture is also sent through the
//   real extraction pipeline (lib/openrouter.js) — as real recorded audio
//   if a matching NNN.wav/.mp3 sits next to NNN.json, otherwise as the
//   fixture's transcript text (documented limitation: these fixtures ship
//   as hand-written transcripts, not recordings from real speakers yet —
//   see scripts/gen-fixtures.js). Schema validity, item correctness, and
//   p50/p95 latency are measured from these real calls.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { checkDangerSafe } from "../lib/danger.js";
import { validateExtraction } from "../lib/validate.js";
import { buildMessages, callExtract } from "../lib/openrouter.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const FIXTURES_DIR = join(__dirname, "fixtures");

const pack = JSON.parse(readFileSync(join(ROOT, "packs/te.json"), "utf8"));
const schema = JSON.parse(readFileSync(join(ROOT, "lib/schema.json"), "utf8"));

const apiKey = process.env.OPENROUTER_API_KEY;
const model = process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash";
const liveMode = Boolean(apiKey);

function loadFixtures() {
  return readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ ...JSON.parse(readFileSync(join(FIXTURES_DIR, f), "utf8")), _file: f }));
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

/** Crude, documented item scorer: her_words must match exactly (trimmed,
 * case-insensitive) and, for medicines, status must also match. No partial
 * credit — matching the PRD: "An item counts as correct only if her_words,
 * status and the duration are all right." (duration is treated loosely here
 * since it's free text; her_words + status is the strict part we score.) */
function scoreItems(expectedList, actualList, { withStatus } = {}) {
  let correct = 0;
  for (const exp of expectedList ?? []) {
    const expWords = (exp.her_words ?? "").trim().toLowerCase();
    const hit = (actualList ?? []).find((a) => (a.her_words ?? "").trim().toLowerCase() === expWords && (!withStatus || a.status === exp.status));
    if (hit) correct++;
  }
  return { correct, total: (expectedList ?? []).length };
}

async function main() {
  const fixtures = loadFixtures();
  console.log(`Loaded ${fixtures.length} fixtures from evals/fixtures/`);
  console.log(`Mode: ${liveMode ? `LIVE (model: ${model})` : "OFFLINE (no OPENROUTER_API_KEY — danger-check only, schema/latency reported as n/a)"}`);
  console.log("");

  const dangerResults = [];
  const liveResults = [];

  for (const fx of fixtures) {
    const dangerResult = checkDangerSafe(fx.transcript, pack.danger, fx.expectedGarbled);
    const dangerPass = dangerResult.status === fx.expectedDanger;
    dangerResults.push({ id: fx.id, category: fx.category, expected: fx.expectedDanger, got: dangerResult.status, pass: dangerPass });

    if (liveMode) {
      const wavPath = ["wav", "mp3"].map((ext) => join(FIXTURES_DIR, `${fx.id}.${ext}`)).find(existsSync);
      const convState = { speaker: fx.speaker, language: fx.language ?? pack.code, questionsAsked: 0, maxQuestions: 4, priorItems: [] };
      let messages;
      if (wavPath) {
        const audioBase64 = readFileSync(wavPath).toString("base64");
        messages = buildMessages({ audioBase64, audioFormat: wavPath.endsWith(".mp3") ? "mp3" : "wav", convState });
      } else {
        messages = buildMessages({ typedText: fx.transcript, convState });
      }

      const result = await callExtract({ apiKey, model, schema, messages });
      let itemScore = null;
      let validAfterCheck = result.ok;
      if (result.ok && fx.expectedExtraction) {
        const med = scoreItems(fx.expectedExtraction.medicines, result.data.medicines, { withStatus: true });
        const sym = scoreItems(fx.expectedExtraction.symptoms, result.data.symptoms, {});
        itemScore = { correct: med.correct + sym.correct, total: med.total + sym.total };
      }
      liveResults.push({ id: fx.id, category: fx.category, ok: result.ok, attempts: result.attempts, latencyMs: result.latencyMs, itemScore, usedAudio: Boolean(wavPath), error: result.ok ? null : result.error });
    }
  }

  // ---- Danger-check table (always real, always runs) ----------------------
  const dangerSignFixtures = dangerResults.filter((r) => r.category === "danger_sign");
  const nonDangerFixtures = dangerResults.filter((r) => r.category !== "danger_sign");
  const recall = dangerSignFixtures.length ? dangerSignFixtures.filter((r) => r.pass).length / dangerSignFixtures.length : null;
  const falseAlarms = nonDangerFixtures.filter((r) => r.got === "emergency").length;
  const failedDanger = dangerResults.filter((r) => !r.pass);

  console.log("=== Danger-sign check (deterministic, no model, no network) ===");
  console.log(`Danger-sign recall:     ${fmtPct(recall)}  (target: 100%, no exceptions)`);
  console.log(`False danger alarms:    ${falseAlarms} / ${nonDangerFixtures.length} non-danger fixtures  (target: as low as possible; we accept over-asking, never under-flagging)`);
  if (failedDanger.length) {
    console.log("\nFAILED danger-check fixtures (these must be fixed before anything ships):");
    for (const f of failedDanger) {
      console.log(`  [${f.id}] ${f.category}: expected ${f.expected}, got ${f.got}`);
    }
  } else {
    console.log("All danger-check fixtures passed.");
  }
  console.log("");

  // ---- Live extraction table (only meaningful with a key) ------------------
  console.log("=== Extraction quality (live model) ===");
  if (!liveMode) {
    console.log("n/a — no OPENROUTER_API_KEY set. This is expected for a clone-and-run judge; DEMO_MODE covers the UI flow separately.");
    console.log("Set OPENROUTER_API_KEY in .env and re-run `npm run eval` to score real extraction quality.");
  } else {
    const okResults = liveResults.filter((r) => r.ok);
    const schemaValidity = liveResults.length ? okResults.length / liveResults.length : null;
    const latencies = okResults.map((r) => r.latencyMs).sort((a, b) => a - b);
    const p50 = percentile(latencies, 50);
    const p95 = percentile(latencies, 95);
    const scored = liveResults.filter((r) => r.itemScore);
    const totalCorrect = scored.reduce((a, r) => a + r.itemScore.correct, 0);
    const totalItems = scored.reduce((a, r) => a + r.itemScore.total, 0);

    console.log(`Schema validity:            ${fmtPct(schemaValidity)}  (target: 100% — a parse failure in the demo is fatal)`);
    console.log(`First-pass item correctness: ${totalItems ? fmtPct(totalCorrect / totalItems) : "n/a"}  (${totalCorrect}/${totalItems} items — hill-climb this)`);
    console.log(`Latency p50 / p95:           ${p50 ?? "n/a"}ms / ${p95 ?? "n/a"}ms  (target: <3000ms / <5000ms)`);
    const usedAudioCount = liveResults.filter((r) => r.usedAudio).length;
    console.log(`(${usedAudioCount}/${liveResults.length} fixtures used a real .wav/.mp3; the rest sent transcript text — add recordings to evals/fixtures/ to close that gap)`);

    const failures = liveResults.filter((r) => !r.ok);
    if (failures.length) {
      console.log("\nFailed live calls:");
      for (const f of failures) console.log(`  [${f.id}] ${f.category}: ${f.error}`);
    }
  }

  console.log("");
  const byCategory = {};
  for (const r of dangerResults) {
    byCategory[r.category] = byCategory[r.category] ?? { pass: 0, total: 0 };
    byCategory[r.category].total++;
    if (r.pass) byCategory[r.category].pass++;
  }
  console.log("=== Fixture coverage ===");
  for (const [cat, { pass, total }] of Object.entries(byCategory)) {
    console.log(`  ${cat.padEnd(18)} ${pass}/${total} danger-check correct`);
  }

  const exitCode = failedDanger.length > 0 ? 1 : 0;
  if (exitCode) {
    console.log("\nExiting non-zero: a danger-check fixture failed. Fix lib/danger.js or the fixture before shipping.");
  }
  process.exit(exitCode);
}

function fmtPct(x) {
  if (x === null || Number.isNaN(x)) return "n/a";
  return `${(x * 100).toFixed(1)}%`;
}

main().catch((err) => {
  console.error("Eval harness crashed:", err);
  process.exit(1);
});
