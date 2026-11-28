import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { checkDanger, checkDangerSafe } from "./danger.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pack = JSON.parse(readFileSync(join(__dirname, "../packs/te.json"), "utf8")).danger;

// --- 1. Each danger stem alone triggers emergency ---------------------------
test("each Telugu danger stem alone triggers emergency", () => {
  const telugu = ["ఛాతీ నొప్పి", "చెస్ట్ పెయిన్", "ఆయాసం", "చచ్చుబడ", "మాట ముద్ద", "స్పృహ తప్ప"];
  for (const stem of telugu) {
    const r = checkDanger(stem, pack);
    assert.equal(r.status, "emergency", `expected emergency for stem "${stem}", got ${r.status}`);
  }
});

test("each English danger stem alone triggers emergency", () => {
  const english = ["chest pain", "breathless", "paralysis", "slurring", "fainted"];
  for (const phrase of english) {
    const r = checkDanger(phrase, pack);
    assert.equal(r.status, "emergency", `expected emergency for "${phrase}", got ${r.status}`);
  }
});

// --- 2. Each stem inside a longer natural sentence triggers emergency ------
test("stems inside a longer natural sentence still trigger emergency", () => {
  const sentences = [
    "అమ్మకి ఛాతీ నొప్పి, ఆయాసం", // the Take B attendant line from the demo script
    "నిన్న రాత్రి నుండి ఆయనకి మాట ముద్దగా వస్తోంది, భయమేస్తోంది",
    "she said her father suddenly had chest pain while climbing the stairs this morning",
    "his left arm suddenly went weak and his speech was slurring, we got scared and called you",
  ];
  for (const s of sentences) {
    const r = checkDanger(s, pack);
    assert.equal(r.status, "emergency", `expected emergency for "${s}", got ${r.status}`);
  }
});

// --- 3. "I don't know" / తెలియదు does not trigger ---------------------------
test("don't-know answers never trigger danger", () => {
  for (const s of ["తెలియదు", "I don't know", "చెప్పను", "nothing like that, I don't know"]) {
    const r = checkDanger(s, pack);
    assert.equal(r.status, "clear", `expected clear for "${s}", got ${r.status}`);
  }
});

// --- 4. The Round-1 bug: know / normal / nose must never suppress a real ---
//        danger stem, because they are not the word "no".
test("sentences containing know/normal/nose do not suppress a real danger stem", () => {
  const cases = [
    "I know she has chest pain since this morning",
    "her breathing sounds normal most days but she had chest pain just now",
    "there is blood from her nose and also chest pain",
  ];
  for (const s of cases) {
    const r = checkDanger(s, pack);
    assert.equal(r.status, "emergency", `"know/normal/nose" wrongly suppressed danger for: "${s}"`);
  }
});

test("'no' as its own word is still read as a real negation when a stem is present", () => {
  const r = checkDanger("chest pain no not really", pack);
  assert.equal(r.status, "reask");
});

// --- 5. Explicit denial re-asks rather than escalating ---------------------
test("explicit denial re-asks instead of escalating", () => {
  const cases = ["ఛాతీ నొప్పి లేదు", "no chest pain", "ఆయాసం కాదు"];
  for (const s of cases) {
    const r = checkDanger(s, pack);
    assert.equal(r.status, "reask", `expected reask for "${s}", got ${r.status}`);
  }
});

test("documented accepted limitation: mixed yes/no in one sentence re-asks, is not resolved per-clause", () => {
  // "chest pain yes, breathlessness no" — a sentence-level check cannot tell
  // the negation applies only to the second clause. This is the known,
  // accepted failure mode: fail-to-ask, never fail-to-flag. Put this in the
  // deck before a doctor on the panel asks.
  const r = checkDanger("ఛాతీ నొప్పి ఉంది, ఆయాసం లేదు", pack);
  assert.equal(r.status, "reask");
  assert.ok(r.matchedStems.length >= 1);
});

// --- 6. An empty or garbled transcript never triggers emergency ------------
test("empty transcript never triggers emergency", () => {
  for (const s of ["", "   ", "\n\t"]) {
    const r = checkDanger(s, pack);
    assert.equal(r.status, "clear");
    assert.equal(r.empty, true);
  }
});

test("non-string input never triggers emergency", () => {
  for (const v of [null, undefined, 42, {}]) {
    const r = checkDanger(v, pack);
    assert.equal(r.status, "clear");
  }
});

test("a transcript flagged garbled by the model is always treated as clear, even if it happens to contain a stem-like fragment", () => {
  const r = checkDangerSafe("ch... pa... garbled nonsense", pack, true);
  assert.equal(r.status, "clear");
});

test("garbled-but-false flag still runs the real check", () => {
  const r = checkDangerSafe("chest pain", pack, false);
  assert.equal(r.status, "emergency");
});

// --- extras: labels, and confirming clean negatives are clear, not reask ---
test("a plain safe sentence with no stem at all is clear, not reask", () => {
  const r = checkDanger("సుగర్ మాత్రలు వేసుకుంటున్నాను, బానే ఉంది", pack);
  assert.equal(r.status, "clear");
});

test("matchedLabels gives a human-readable reason for the escalation", () => {
  const r = checkDanger("he had chest pain and then fainted", pack);
  assert.equal(r.status, "emergency");
  assert.ok(r.matchedLabels.includes("chest pain"));
  assert.ok(r.matchedLabels.includes("fainting / loss of consciousness"));
});
