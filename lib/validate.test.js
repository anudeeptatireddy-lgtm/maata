import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { validateAgainstSchema, checkDrugNamingViolations, validateExtraction } from "./validate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(readFileSync(join(__dirname, "./schema.json"), "utf8"));

function validSample(overrides = {}) {
  return {
    transcript: "షుగర్ మాత్రలు అయిపోయాయి",
    answered_by: "patient",
    language: "te",
    garbled: false,
    medicines: [
      {
        her_words: "పెద్ద బిళ్ళ",
        gloss_en: "big tablet (not named)",
        status: "taking",
        since_her: "వారం నుంచి",
        since_en: "for a week",
        reason_her: "",
        reason_en: "",
        confidence: "high",
      },
    ],
    symptoms: [],
    skipped: [],
    unclear: [],
    next_question: null,
    ...overrides,
  };
}

test("a well-formed extraction validates clean", () => {
  const r = validateAgainstSchema(validSample(), schema);
  assert.equal(r.valid, true, r.errors.join("; "));
});

test("a bad enum value fails validation", () => {
  const r = validateAgainstSchema(validSample({ language: "fr" }), schema);
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes("language")));
});

test("a bad medicine status enum fails the whole response", () => {
  const bad = validSample();
  bad.medicines[0].status = "cured"; // not in the enum
  const r = validateAgainstSchema(bad, schema);
  assert.equal(r.valid, false);
});

test("a missing required field fails validation", () => {
  const bad = validSample();
  delete bad.garbled;
  const r = validateAgainstSchema(bad, schema);
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes("garbled")));
});

test("an extra, undeclared field fails strict validation", () => {
  const bad = validSample({ diagnosis: "diabetes" }); // the model must never add this field
  const r = validateAgainstSchema(bad, schema);
  assert.equal(r.valid, false);
});

test("next_question may be null", () => {
  const r = validateAgainstSchema(validSample({ next_question: null }), schema);
  assert.equal(r.valid, true, r.errors.join("; "));
});

test("next_question, when present, is itself validated", () => {
  const good = validSample({ next_question: { type: "status", item: "big tablet", text: "ఇంకా ఏమైనా ఉందా?" } });
  assert.equal(validateAgainstSchema(good, schema).valid, true);

  const bad = validSample({ next_question: { type: "status", item: "big tablet" } }); // missing text
  assert.equal(validateAgainstSchema(bad, schema).valid, false);
});

// --- drug naming guard ------------------------------------------------------

test("a gloss that names a drug absent from her_words is flagged", () => {
  const data = validSample();
  data.medicines[0] = {
    ...data.medicines[0],
    her_words: "పెద్ద బిళ్ళ",
    gloss_en: "Metformin", // she never said this; the model inferred the molecule
  };
  const r = checkDrugNamingViolations(data);
  assert.equal(r.valid, false);
  assert.equal(r.violations[0].drug, "metformin");
});

test("a gloss marked (not named) is never flagged, even if it discusses a drug class", () => {
  const data = validSample();
  data.medicines[0].gloss_en = "sugar tablet (not named)";
  const r = checkDrugNamingViolations(data);
  assert.equal(r.valid, true);
});

test("a drug name she actually said herself (code-mixed) is not flagged", () => {
  // Code-mixed speech: she names the drug in the Latin script herself,
  // inline in an otherwise-Telugu sentence — common for brand names.
  const data = validSample();
  data.medicines[0] = {
    ...data.medicines[0],
    her_words: "metformin వేసుకుంటున్నా, డాక్టర్ ఇచ్చింది",
    gloss_en: "taking metformin, the doctor gave it",
  };
  const r = checkDrugNamingViolations(data);
  assert.equal(r.valid, true, "drug name present in her own words must not be flagged");
});

test("validateExtraction combines schema and naming checks into one pass/fail", () => {
  const data = validSample();
  data.medicines[0].gloss_en = "Dolo 650";
  const r = validateExtraction(data, schema);
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes("dolo")));
});
