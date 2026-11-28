// lib/validate.js
//
// Two independent guards, both described in the PRD as code the model does
// not get to break:
//
//   1. validateAgainstSchema — a small, generic JSON-Schema-subset validator
//      (type, enum, required, additionalProperties, array items, nullable
//      unions) that checks every OpenRouter response against lib/schema.json.
//      One bad enum value fails the whole response and triggers the retry.
//
//   2. checkDrugNamingViolations — a cheap, explicit enforcement of "never
//      name a drug she did not name". It is deliberately not a clinical NLP
//      system: it is a curated list of common India-OPD drug names, checked
//      against each medicine's gloss_en. If the gloss contains a name that
//      her_words does not, and the model has not marked it "(not named)",
//      the item is rejected. This is a heuristic guard, not a guarantee —
//      documented as such.

/**
 * @param {unknown} value
 * @param {any} schema
 * @param {string} path
 * @param {string[]} errors
 */
function walk(value, schema, path, errors) {
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (!types.includes(actual)) {
      errors.push(`${path}: expected type ${types.join("|")}, got ${actual}`);
      return;
    }
    if (actual === "null") return; // nothing further to check on a null branch
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: value ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
    return;
  }

  if (schema.type === "object" || (Array.isArray(schema.type) && schema.type.includes("object") && value !== null)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return; // type check above already reported it
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!(key in value)) {
        errors.push(`${path}.${key}: missing required field`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          errors.push(`${path}.${key}: unexpected field not in schema`);
        }
      }
    }
    for (const [key, subSchema] of Object.entries(props)) {
      if (key in value) {
        walk(value[key], subSchema, `${path}.${key}`, errors);
      }
    }
  }

  if (schema.type === "array" && Array.isArray(value) && schema.items) {
    value.forEach((item, i) => walk(item, schema.items, `${path}[${i}]`, errors));
  }
}

/**
 * @param {unknown} data
 * @param {{schema: any}} schemaWrapper - the lib/schema.json shape, with the
 *   real JSON Schema under `.schema`.
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateAgainstSchema(data, schemaWrapper) {
  const errors = [];
  walk(data, schemaWrapper.schema, "$", errors);
  return { valid: errors.length === 0, errors };
}

// A deliberately non-exhaustive list of common India-OPD drug generics and
// brand names. Extend this list, don't rewrite the check, when a new one
// shows up in a fixture.
export const KNOWN_DRUG_NAMES = [
  "metformin", "glimepiride", "glibenclamide", "glyciphage", "glucophage", "voglibose",
  "sitagliptin", "insulin", "lantus", "mixtard", "human actrapid",
  "amlodipine", "telmisartan", "losartan", "enalapril", "ramipril", "atenolol",
  "metoprolol", "hydrochlorothiazide", "furosemide", "lasix", "digoxin",
  "atorvastatin", "rosuvastatin", "aspirin", "clopidogrel", "warfarin",
  "paracetamol", "crocin", "dolo", "combiflam", "calpol", "ibuprofen", "diclofenac",
  "omeprazole", "pantoprazole", "ranitidine",
  "azithromycin", "amoxicillin", "cephalexin", "ciprofloxacin",
  "levothyroxine", "thyroxine", "eltroxin",
  "salbutamol", "albuterol", "asthalin", "prednisolone", "deriphyllin",
];

/**
 * Known limitation: this is a plain substring check in Latin script. It
 * catches a model that invents a molecule name purely from symptom
 * description, and it catches code-mixed speech where she says the drug
 * name herself in Latin letters. It does NOT transliterate her_words from
 * Telugu script to compare against an English drug name — her_words in pure
 * Telugu script will never contain the Latin string "metformin" even if she
 * said మెట్‌ఫార్మిన్. That gap is accepted for this build: the schema's own
 * instruction to the model ("never name a drug she did not name") is the
 * first line of defense; this is the cheap, explicit second line, not a
 * clinical NLP system.
 * @param {{her_words?: string, gloss_en?: string}} item
 * @returns {string|null} the offending drug name, or null if the item is clean.
 */
export function findDrugNamingViolation(item) {
  const gloss = (item?.gloss_en ?? "").toLowerCase();
  if (gloss.includes("(not named)")) return null;
  const words = (item?.her_words ?? "").toLowerCase();
  for (const drug of KNOWN_DRUG_NAMES) {
    if (gloss.includes(drug) && !words.includes(drug)) {
      return drug;
    }
  }
  return null;
}

/**
 * Runs findDrugNamingViolation over every medicine in a parsed extraction.
 * @param {{medicines?: Array<{her_words?: string, gloss_en?: string}>}} data
 * @returns {{valid: boolean, violations: Array<{index: number, drug: string}>}}
 */
export function checkDrugNamingViolations(data) {
  const violations = [];
  (data?.medicines ?? []).forEach((item, index) => {
    const drug = findDrugNamingViolation(item);
    if (drug) violations.push({ index, drug });
  });
  return { valid: violations.length === 0, violations };
}

/**
 * The one call servers/evals should use: schema + naming guard together.
 * @param {unknown} data
 * @param {{schema: any}} schemaWrapper
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateExtraction(data, schemaWrapper) {
  const schemaResult = validateAgainstSchema(data, schemaWrapper);
  const errors = [...schemaResult.errors];
  if (schemaResult.valid) {
    const naming = checkDrugNamingViolations(data);
    for (const v of naming.violations) {
      errors.push(`medicines[${v.index}].gloss_en: names drug "${v.drug}" not present in her_words`);
    }
  }
  return { valid: errors.length === 0, errors };
}
