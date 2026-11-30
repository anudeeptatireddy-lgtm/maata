// lib/keywords.test.js — the six tests the PRD requires before anything
// ships, run against the same Telugu danger pack the rest of the app uses
// (packs/te.json's own `danger` block), so this is exercised against the
// real lexicon, not a hand-picked toy list.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { classify } from "./keywords.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const te = JSON.parse(readFileSync(join(__dirname, "../packs/te.json"), "utf8"));
const pack = te.danger;

test("each danger stem alone and inside a sentence triggers 'danger'", () => {
  for (const stem of pack.stems) {
    assert.equal(classify(stem, pack).type, "danger", `stem alone: "${stem}"`);
    assert.equal(classify(`అమ్మకి ${stem} ఉంది`, pack).type, "danger", `stem in a sentence: "${stem}"`);
  }
});

test("know, normal, nose in a sentence never suppress a real stem", () => {
  // "ఆయాసం" (breathlessness) is a real stem; these English filler words
  // sharing letters with negation words must not be mistaken for "no".
  assert.equal(classify("she knows her normal routine but has ఆయాసం", pack).type, "danger");
  assert.equal(classify("his nose is fine, ఛాతీ నొప్పి undi", pack).type, "danger");
});

test("explicit denial returns re-ask, not danger", () => {
  const result = classify("ఆయాసం లేదు", pack); // "no breathlessness"
  assert.notEqual(result.type, "danger", "a negated stem must never classify as 'danger'");
  assert.equal(result.danger.status, "reask", "the negated case is still distinguishable as 'reask', not plain 'clear'");
});

test("empty or garbled transcript never triggers danger", () => {
  assert.equal(classify("", pack).type, "none");
  assert.equal(classify("   ", pack).type, "none");
  assert.equal(classify("ఛాతీ నొప్పి", pack, { garbled: true }).type, "none", "a model-flagged-garbled transcript must be ignored even if it contains a real stem");
});

test('"నర్స్ కావాలి" returns nurse from any screen', () => {
  assert.equal(classify("నర్స్ కావాలి", pack).type, "nurse");
  assert.equal(classify("నాకు నర్స్ కావాలి ఇప్పుడే", pack).type, "nurse", "still 'nurse' embedded in a longer sentence");
  assert.equal(classify("నర్స్‌ని పిలవండి", pack).type, "nurse");
});

test("a danger stem plus a nurse request returns danger (danger wins)", () => {
  const result = classify("ఛాతీ నొప్పి, నర్స్ కావాలి", pack);
  assert.equal(result.type, "danger");
});

// Beyond the required six: the command detection this classifier also owns.
test("navigation/confirmation commands are detected, with repair text captured for 'no'", () => {
  assert.equal(classify("మళ్ళీ చెప్పు", pack).command, "repeat");
  assert.equal(classify("వెనక్కి", pack).command, "back");
  assert.equal(classify("తెలియదు", pack).command, "dontknow");
  assert.equal(classify("అవును", pack).command, "yes");

  const bareNo = classify("కాదు", pack);
  assert.equal(bareNo.command, "no");
  assert.equal(bareNo.repairText, undefined, "a bare 'no' carries no repair text");

  const slotRepair = classify("కాదు, మూడు వారాలు", pack); // "no, three weeks"
  assert.equal(slotRepair.command, "no");
  assert.equal(slotRepair.repairText, "మూడు వారాలు");
});

test("a plain transcript with no danger/nurse/command content classifies as 'none'", () => {
  assert.equal(classify("షుగర్ మాత్రలు వేసుకుంటున్నాను", pack).type, "none");
});
