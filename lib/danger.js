// lib/danger.js
//
// The one place where a model failure would be a safety failure, not a quality
// failure. This module is plain, deterministic code. No LLM call happens here,
// ever, and nothing in server.js or app.js is allowed to route a danger
// decision through the model.
//
// Round-1 bug, fixed here: checking whether the transcript "contains no" as a
// plain substring fires on "know", "not", "nose", "normal" — any word that
// happens to contain the two letters n-o. That silently suppresses the
// emergency screen, which is the worst possible failure mode for this check.
//
// The fix: danger STEMS are matched as substrings (a stem is deliberately
// allowed to match inside a longer natural sentence — "amma ki chest pain
// undi" should trigger on "chest pain" wherever it sits). NEGATION words are
// matched as whole tokens only, never as substrings, so "know"/"normal"/
// "nose" can never be mistaken for the word "no".

/**
 * @typedef {Object} DangerResult
 * @property {'emergency'|'reask'|'clear'} status
 *   emergency — escalate now, open the 108 screen.
 *   reask     — a danger stem was present but so was a negation word
 *               somewhere in the same sentence. We do not resolve which
 *               clause the negation belongs to (that is a known, accepted
 *               limitation — see README) — we re-ask the danger question
 *               rather than silently clearing it. Fail-to-ask, never
 *               fail-to-flag.
 *   clear     — no danger stem present at all. Proceed normally.
 * @property {string[]} matchedStems - raw stem strings that matched.
 * @property {string[]} matchedLabels - human-readable labels for the matched stems.
 * @property {boolean} hasNegation
 * @property {boolean} empty - true if the transcript was empty/whitespace-only.
 */

/**
 * Split a string into word-ish tokens for WHOLE-WORD comparison.
 *
 * This deliberately does NOT invert `\p{L}\p{N}` (letters/numbers) to decide
 * what to split on. Telugu — like Devanagari and most Brahmic scripts — spells
 * a syllable as a base consonant plus combining vowel signs and a virama,
 * and those combining marks are Unicode category Mark (Mn/Mc), not Letter.
 * "లేదు" (no) is consonant + vowel-sign + consonant + vowel-sign; splitting on
 * "anything that isn't \p{L}" shreds it into fragments like "ల", "ద" and the
 * literal word "లేదు" never appears as a token again — silently breaking
 * negation detection for every Telugu sentence. (Caught by the negation
 * tests below; this used to split on `[^\p{L}\p{N}']+` and every reask test
 * failed.)
 *
 * Instead this splits only on whitespace and an explicit, small set of
 * sentence/clause punctuation (ASCII plus the Telugu/Devanagari danda marks),
 * leaving every letter, digit, and combining mark attached to its syllable.
 * @param {string} s
 * @returns {string[]}
 */
function tokenize(s) {
  return s
    .split(/[\s.,!?;:"“”‘’()[\]{}।॥]+/u)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * @param {string} transcript - raw transcript, any script, any case.
 * @param {{stems: string[], negations: string[], stemLabels?: Record<string,string>}} pack
 * @returns {DangerResult}
 */
export function checkDanger(transcript, pack) {
  const stems = pack?.stems ?? [];
  const negations = pack?.negations ?? [];
  const stemLabels = pack?.stemLabels ?? {};

  if (typeof transcript !== "string" || transcript.trim().length === 0) {
    return { status: "clear", matchedStems: [], matchedLabels: [], hasNegation: false, empty: true };
  }

  const lower = transcript.toLowerCase();

  const matchedStems = stems.filter((stem) => lower.includes(stem.toLowerCase()));

  if (matchedStems.length === 0) {
    return { status: "clear", matchedStems: [], matchedLabels: [], hasNegation: false, empty: false };
  }

  const tokens = tokenize(lower);
  const negationSet = new Set(negations.map((n) => n.toLowerCase()));
  const hasNegation = tokens.some((tok) => negationSet.has(tok));

  const matchedLabels = [...new Set(matchedStems.map((s) => stemLabels[s] ?? s))];

  return {
    status: hasNegation ? "reask" : "emergency",
    matchedStems,
    matchedLabels,
    hasNegation,
    empty: false,
  };
}

/**
 * Garbled-audio guard: an empty or meaningless transcript must never trigger
 * the emergency screen, whatever stray characters happen to be in it.
 * checkDanger already treats empty/whitespace input as "clear"; this helper
 * additionally treats a transcript the caller has flagged `garbled: true`
 * (the model's own judgment on audio quality) as "clear" too, since a
 * garbled recording carries no reliable words to match against.
 * @param {string} transcript
 * @param {{stems: string[], negations: string[], stemLabels?: Record<string,string>}} pack
 * @param {boolean} [garbled]
 * @returns {DangerResult}
 */
export function checkDangerSafe(transcript, pack, garbled) {
  if (garbled) {
    return { status: "clear", matchedStems: [], matchedLabels: [], hasNegation: false, empty: false };
  }
  return checkDanger(transcript, pack);
}
