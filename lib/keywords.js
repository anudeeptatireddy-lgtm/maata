// lib/keywords.js
//
// PRD v2 Step 1: one classifier, run on every transcript before anything
// else, in code, with no model involved. Returns exactly one of
// 'danger' | 'nurse' | 'command' | 'none'. Checked in that order — a
// danger stem always wins over a nurse request or command in the same
// utterance, since escalation can never be the second-priority outcome.
//
// This wraps lib/danger.js rather than reimplementing stem/negation
// matching — that module's whole-word negation fix (see its own header
// comment) is exactly the safety property this still needs, and
// "one implementation of each rule, never two" is this project's existing
// rule for shared logic (see README "Architecture").

import { checkDangerSafe } from "./danger.js";

const NURSE_PHRASES = ["నర్స్ కావాలి", "నర్స్‌ని పిలవండి", "నర్సుని పిలవండి", "nurse"];

// Order matters only in that each is checked independently; a transcript
// matching more than one (unlikely in practice) returns whichever is found
// first in this list.
const COMMANDS = [
  { command: "repeat", phrases: ["మళ్ళీ చెప్పు"] },
  { command: "back", phrases: ["వెనక్కి"] },
  { command: "dontknow", phrases: ["తెలియదు"] },
  // "కాదు" alone is a plain disconfirm; "కాదు, <...>" is a slot-level
  // correction (PRD rule 5) — both are the same command here, with
  // `repairText` carrying whatever followed the word, if anything, so a
  // caller can tell the two apart and use the repair text if present.
  { command: "no", phrases: ["కాదు"] },
  { command: "yes", phrases: ["అవును"] },
];

/**
 * @typedef {Object} Classification
 * @property {'danger'|'nurse'|'command'|'none'} type
 * @property {import('./danger.js').DangerResult} [danger] - present whenever
 *   a danger stem was found, even if negated (type is still 'none' in the
 *   negated/re-ask case — see danger.status to tell 'reask' from truly
 *   'clear'). Callers that specifically run the danger-question screen use
 *   this to decide whether to re-ask rather than silently proceed.
 * @property {string} [command] - present when type === 'command'.
 * @property {string} [repairText] - present when command === 'no' and
 *   something followed the word "కాదు" in the same utterance.
 */

/**
 * @param {string} transcript
 * @param {{stems: string[], negations: string[], stemLabels?: Record<string,string>}} dangerPack
 * @param {{garbled?: boolean}} [opts]
 * @returns {Classification}
 */
export function classify(transcript, dangerPack, { garbled = false } = {}) {
  const danger = checkDangerSafe(transcript, dangerPack, garbled);
  if (danger.status === "emergency") {
    return { type: "danger", danger };
  }

  if (typeof transcript === "string" && transcript.trim().length > 0 && !garbled) {
    const lower = transcript.toLowerCase();

    if (NURSE_PHRASES.some((p) => lower.includes(p.toLowerCase()))) {
      return { type: "nurse", danger };
    }

    for (const { command, phrases } of COMMANDS) {
      for (const phrase of phrases) {
        const idx = lower.indexOf(phrase.toLowerCase());
        if (idx === -1) continue;
        if (command === "no") {
          const rest = transcript.slice(idx + phrase.length).replace(/^[\s,，、]+/u, "").trim();
          return { type: "command", command, danger, ...(rest ? { repairText: rest } : {}) };
        }
        return { type: "command", command, danger };
      }
    }
  }

  // Covers both a truly clear transcript AND a negated danger stem
  // ("re-ask, not danger" — PRD's own required test) — the danger-question
  // screen distinguishes the two via `danger.status` ('clear' vs 'reask');
  // neither is an escalation, a nurse request, or a navigation command.
  return { type: "none", danger };
}
