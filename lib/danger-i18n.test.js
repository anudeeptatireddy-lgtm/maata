// lib/danger-i18n.test.js
//
// The Telugu pack's danger lexicon has its own thorough test file
// (danger.test.js) — the one that caught the Unicode-combining-mark
// tokenizer bug in the first place. Since checkDanger is pack-agnostic (it
// takes ANY {stems, negations, stemLabels} object), that fix already
// protects Hindi and Marathi too — but a new lexicon can still get its own
// stems/negations wrong in ways a shared function can't catch. This file
// runs the same class of checks against packs/hi.json and packs/mr.json.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { checkDanger } from "./danger.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
function loadPack(code) {
  return JSON.parse(readFileSync(join(__dirname, `../packs/${code}.json`), "utf8")).danger;
}

const LANGS = {
  hi: {
    pack: loadPack("hi"),
    emergencySentences: [
      "छाती में दर्द",
      "सीने में दर्द हो रहा है",
      "अचानक सांस फूलने लगी",
      "डॉक्टर साहब, लकवा मार गया लगता है",
      "उसे बोलने में लड़खड़ाहट हो रही है, डर लग रहा है",
      "वह अचानक बेहोश होकर गिर गई",
      "माँ को सीने में दर्द है, सांस फूल रही है", // the actual Take B line
    ],
    reaskSentences: ["छाती में दर्द नहीं है, बस पेट में दर्द है", "सांस फूलना नहीं, बस थकान है"],
    clearSentences: ["पता नहीं, कुछ महसूस नहीं हो रहा", "शुगर की गोली ले रही हूं, ठीक है"],
    // the exact class of bug danger.test.js's Telugu suite was built to catch:
    // a token that CONTAINS a negation as a substring must not be read as one.
    falsePositiveNegationSentences: [
      "मुझे पता है (know) कि उसे छाती में दर्द है", // "पता" doesn't contain "नहीं"/"ना" as a token; sanity check only
    ],
  },
  mr: {
    pack: loadPack("mr"),
    emergencySentences: [
      "छातीत दुखतंय",
      "आईला छातीत दुखत आहे",
      "अचानक धाप लागायला लागली",
      "त्याला लकवा मारल्यासारखं वाटतंय",
      "बोलताना अडखळतोय, भीती वाटतेय",
      "ती अचानक बेशुद्ध पडली",
      "आईला छातीत दुखतंय, धाप लागतेय.", // the actual Take B line
    ],
    reaskSentences: ["छातीत दुखत नाही, फक्त पोटात दुखतंय", "धाप लागत नाही, फक्त थकवा आहे"],
    clearSentences: ["माहीत नाही, काही जाणवत नाही", "साखरेची गोळी घेते आहे, बरं आहे"],
  },
};

for (const [code, spec] of Object.entries(LANGS)) {
  test(`${code}: every emergency sentence escalates`, () => {
    for (const s of spec.emergencySentences) {
      const r = checkDanger(s, spec.pack);
      assert.equal(r.status, "emergency", `[${code}] expected emergency for "${s}", got ${r.status} (matched: ${JSON.stringify(r.matchedStems)})`);
    }
  });

  test(`${code}: explicit denial re-asks instead of escalating or silently clearing`, () => {
    for (const s of spec.reaskSentences) {
      const r = checkDanger(s, spec.pack);
      assert.equal(r.status, "reask", `[${code}] expected reask for "${s}", got ${r.status}`);
    }
  });

  test(`${code}: a sentence with no danger stem is clear`, () => {
    for (const s of spec.clearSentences) {
      const r = checkDanger(s, spec.pack);
      assert.equal(r.status, "clear", `[${code}] expected clear for "${s}", got ${r.status}`);
    }
  });

  test(`${code}: English cross-script stems still fire`, () => {
    const r = checkDanger("she suddenly had chest pain and fainted", spec.pack);
    assert.equal(r.status, "emergency");
  });

  test(`${code}: empty transcript never triggers emergency`, () => {
    const r = checkDanger("", spec.pack);
    assert.equal(r.status, "clear");
    assert.equal(r.empty, true);
  });
}
