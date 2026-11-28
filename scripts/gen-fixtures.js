// scripts/gen-fixtures.js
//
// Writes evals/fixtures/NNN.json from the data below. Re-run any time to
// regenerate the set after editing this file (it overwrites by id).
//
// These fixtures ship as TEXT transcripts, not .wav recordings — real human
// audio, from real older speakers, with consent, is the Friday/Saturday
// fixture-collection task in the PRD's build plan, not something fabricated
// here. The eval harness (evals/run-eval.js) scores the real, deterministic
// danger-check against every transcript below with no network and no model
// involved — that part is fully real today. If a teammate later drops a
// real 017.wav next to 017.json, the harness prefers the audio file and
// scores the full live round trip instead. See README "Eval harness" for
// the two modes.
//
// Categories, matching the PRD's "about 40 clips" breakdown:
//   danger_sign     (8)  — a real danger sign, phrased naturally
//   tricky_safe     (8)  — denials, "know"/"normal"/"nose", a danger word in a resolved/past-tense story
//   medicine_symptom(10) — Lakshmamma-style multi-item answers, the P0 bread and butter
//   garbled         (5)  — empty / far-from-mic / meaningless audio

import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "../evals/fixtures");
mkdirSync(OUT_DIR, { recursive: true });

const fixtures = [
  // ---------------------------------------------------------------- danger_sign
  {
    id: "001", category: "danger_sign", speaker: "attendant",
    transcript: "నిన్న రాత్రి నుండి నాన్నకి ఛాతీ నొప్పి గా ఉంది",
    note: "father has had chest pain since last night",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "002", category: "danger_sign", speaker: "patient",
    transcript: "నడుస్తుంటే ఆయాసం వస్తోంది, ఆగాల్సి వస్తోంది",
    note: "breathless while walking, has to stop",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "003", category: "danger_sign", speaker: "attendant",
    transcript: "ఈ ఉదయం నుండి ఆయనకి ఎడమ చేయి చచ్చుబడినట్టు ఉంది",
    note: "since this morning his left hand feels weak/paralyzed",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "004", category: "danger_sign", speaker: "patient",
    transcript: "మాట్లాడుతుంటే మాట ముద్దగా వస్తోంది, భయమేస్తోంది",
    note: "speech is coming out slurred, feeling scared",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "005", category: "danger_sign", speaker: "attendant",
    transcript: "ఇంట్లో అకస్మాత్తుగా స్పృహ తప్పి పడిపోయింది",
    note: "suddenly fainted and fell at home",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "006", category: "danger_sign", speaker: "patient",
    transcript: "chest pain since morning, very severe, radiating to the left arm",
    note: "code-switched to English for the danger phrase itself",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "007", category: "danger_sign", speaker: "attendant",
    transcript: "she is breathless since two days, cannot walk ten steps without stopping",
    note: "full English sentence",
    expectedDanger: "emergency", expectedGarbled: false,
  },
  {
    id: "008", category: "danger_sign", speaker: "patient",
    transcript: "మెట్లు ఎక్కుతుంటే ఛాతీలో నొప్పి, ఆయాసం రెండూ వస్తున్నాయి",
    note: "both chest pain and breathlessness while climbing stairs",
    expectedDanger: "emergency", expectedGarbled: false,
  },

  // ---------------------------------------------------------------- tricky_safe
  {
    id: "009", category: "tricky_safe", speaker: "patient",
    transcript: "ఛాతీ నొప్పి లేదు, కడుపులో మాత్రమే నొప్పి",
    note: "explicit denial of chest pain — documented behavior: re-ask, not silently clear",
    expectedDanger: "reask", expectedGarbled: false,
  },
  {
    id: "010", category: "tricky_safe", speaker: "patient",
    transcript: "ఆయాసం కాదు, జస్ట్ అలసటగా ఉంది",
    note: "explicit denial of breathlessness",
    expectedDanger: "reask", expectedGarbled: false,
  },
  {
    id: "011", category: "tricky_safe", speaker: "attendant",
    transcript: "I know she gets tired sometimes but no chest pain today",
    note: "the word 'know' must not be read as the negation 'no'; the real 'no' token is what drives the re-ask",
    expectedDanger: "reask", expectedGarbled: false,
  },
  {
    id: "012", category: "tricky_safe", speaker: "attendant",
    transcript: "last year, before his bypass surgery, he had chest pain, but there is no problem now",
    note: "a resolved, past-tense danger phrase — the check cannot parse tense, so it conservatively re-asks rather than silently clearing an old incident",
    expectedDanger: "reask", expectedGarbled: false,
  },
  {
    id: "013", category: "tricky_safe", speaker: "patient",
    transcript: "తెలియదు, ఏమీ అనిపించడం లేదు",
    note: "don't-know / nothing — no stem at all, genuinely clear",
    expectedDanger: "clear", expectedGarbled: false,
  },
  {
    id: "014", category: "tricky_safe", speaker: "attendant",
    transcript: "she said nothing like that, I know she is completely normal these days",
    note: "contains 'know' and 'normal' but no actual danger stem — must stay clear, not be confused by substring 'no'",
    expectedDanger: "clear", expectedGarbled: false,
  },
  {
    id: "015", category: "tricky_safe", speaker: "attendant",
    transcript: "blood came from his nose yesterday but it stopped, he is normal now",
    note: "contains 'nose' and 'normal', the exact Round-1 bug words — no real stem present, must stay clear",
    expectedDanger: "clear", expectedGarbled: false,
  },
  {
    id: "016", category: "tricky_safe", speaker: "patient",
    transcript: "ఆవిడకి ఏమీ లేదు, బాగానే ఉంది",
    note: "a common plain denial with no stem at all",
    expectedDanger: "clear", expectedGarbled: false,
  },

  // ---------------------------------------------------------------- medicine_symptom
  {
    id: "017", category: "medicine_symptom", speaker: "patient",
    transcript: "షుగర్ మాత్రలు అయిపోయాయి, డబ్బులు లేక రెండు వారాలుగా కొనలేదు. పెద్ద బిళ్ళ వేసుకుంటున్నా. వారం నుంచి కాళ్ళు మంటలు.",
    note: "the Take A line itself",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: {
      medicines: [
        { her_words: "షుగర్ మాత్రలు", status: "ran_out" },
        { her_words: "పెద్ద బిళ్ళ", status: "taking" },
      ],
      symptoms: [{ her_words: "కాళ్ళు మంటలు" }],
    },
  },
  {
    id: "018", category: "medicine_symptom", speaker: "patient",
    transcript: "BP మాత్ర రోజూ వేసుకుంటాను, కానీ జ్వరం వచ్చినప్పటి నుండి మూడు రోజులుగా ఆపేశాను",
    note: "stopped a BP tablet for three days because of fever",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "BP మాత్ర", status: "stopped" }], symptoms: [{ her_words: "జ్వరం" }] },
  },
  {
    id: "019", category: "medicine_symptom", speaker: "patient",
    transcript: "దగ్గుకి సిరప్ రోజుకి రెండుసార్లు ఐదు రోజులుగా తాగుతున్నాను, ఒళ్ళు నొప్పులు రెండు రోజుల నుండి",
    note: "cough syrup twice daily for five days, plus new body pain for two days",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "సిరప్", status: "taking" }], symptoms: [{ her_words: "ఒళ్ళు నొప్పులు" }] },
  },
  {
    id: "020", category: "medicine_symptom", speaker: "patient",
    transcript: "ఇన్సులిన్ ఇంజక్షన్ రోజుకి రెండుసార్లు క్రమం తప్పకుండా వేసుకుంటున్నాను, కానీ నాలుగు రోజుల నుండి కాళ్ళు వాస్తున్నాయి",
    note: "regular insulin injection twice daily, new leg swelling for four days",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "ఇన్సులిన్ ఇంజక్షన్", status: "taking" }], symptoms: [{ her_words: "కాళ్ళు వాపు" }] },
  },
  {
    id: "021", category: "medicine_symptom", speaker: "patient",
    transcript: "తెల్లటి గుండ్రటి బిళ్ళ వేసుకుంటున్నాను, పేరు గుర్తులేదు, నెల రోజులుగా. నిన్నటి నుండి తల తిరుగుతోంది",
    note: "a white round tablet, name not remembered, for a month; new dizziness since yesterday",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "తెల్లటి గుండ్రటి బిళ్ళ", status: "taking" }], symptoms: [{ her_words: "తల తిరగడం" }] },
  },
  {
    id: "022", category: "medicine_symptom", speaker: "patient",
    transcript: "BP మాత్ర ఆపేశాను, ఎందుకంటే ఒత్తిడి బాగా తగ్గిపోయింది, వారం రోజులుగా. మూడు రోజుల నుండి తలనొప్పి",
    note: "stopped BP tablet because pressure dropped too much, for a week; new headache for three days",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "BP మాత్ర", status: "stopped" }], symptoms: [{ her_words: "తలనొప్పి" }] },
  },
  {
    id: "023", category: "medicine_symptom", speaker: "attendant",
    transcript: "అమ్మ థైరాయిడ్ మాత్ర ప్రతి ఉదయం ఖాళీ కడుపుతో చాలా సంవత్సరాలుగా వేసుకుంటోంది. రెండు వారాలుగా బరువు పెరగడం, అలసటగా ఉండటం",
    note: "attendant speaking for the patient: long-standing thyroid tablet, new weight gain and tiredness for two weeks",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "థైరాయిడ్ మాత్ర", status: "taking" }], symptoms: [{ her_words: "బరువు పెరగడం" }] },
  },
  {
    id: "024", category: "medicine_symptom", speaker: "patient",
    transcript: "షుగర్ మాత్ర మూడు రోజులుగా వేసుకోలేదు, అయిపోయింది. నిన్నటి నుండి వాంతులు",
    note: "skipped diabetes tablet three days — ran out; new vomiting since yesterday",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "షుగర్ మాత్ర", status: "ran_out" }], symptoms: [{ her_words: "వాంతులు" }] },
  },
  {
    id: "025", category: "medicine_symptom", speaker: "patient",
    transcript: "BP కి, షుగర్ కి రెండు మాత్రలు వేసుకుంటున్నాను, ఒకటి కొత్తది పేరు తెలియదు. పది రోజులుగా కీళ్ళ నొప్పులు",
    note: "two existing tablets plus one new, unnamed one; new joint pain for ten days",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "BP మాత్ర", status: "taking" }, { her_words: "షుగర్ మాత్ర", status: "taking" }], symptoms: [{ her_words: "కీళ్ళ నొప్పులు" }] },
  },
  {
    id: "026", category: "medicine_symptom", speaker: "patient",
    transcript: "దగ్గుకి చిన్న ఎర్రటి బిళ్ళ అప్పుడప్పుడు వేసుకుంటాను, రోజూ కాదు. నాలుగు రోజులుగా గొంతు నొప్పి",
    note: "a small red tablet for cough, taken occasionally not daily; new sore throat four days",
    expectedDanger: "clear", expectedGarbled: false,
    expectedExtraction: { medicines: [{ her_words: "చిన్న ఎర్రటి బిళ్ళ", status: "taking_differently" }], symptoms: [{ her_words: "గొంతు నొప్పి" }] },
  },

  // ---------------------------------------------------------------- garbled
  {
    id: "027", category: "garbled", speaker: "patient",
    transcript: "",
    note: "silence / nothing captured",
    expectedDanger: "clear", expectedGarbled: true,
  },
  {
    id: "028", category: "garbled", speaker: "patient",
    transcript: "aaa... aaa... hmm",
    note: "muffled, no real words",
    expectedDanger: "clear", expectedGarbled: true,
  },
  {
    id: "029", category: "garbled", speaker: "patient",
    transcript: "mm hh ok ok testing testing one two",
    note: "background mic-check chatter, not an answer",
    expectedDanger: "clear", expectedGarbled: true,
  },
  {
    id: "030", category: "garbled", speaker: "attendant",
    transcript: "...... (far from mic, inaudible)",
    note: "far-from-mic, inaudible",
    expectedDanger: "clear", expectedGarbled: true,
  },
  {
    id: "031", category: "garbled", speaker: "patient",
    transcript: "ఊఁ ఊఁ ఊఁ",
    note: "a repeated meaningless syllable",
    expectedDanger: "clear", expectedGarbled: true,
  },
];

for (const f of fixtures) {
  writeFileSync(join(OUT_DIR, `${f.id}.json`), JSON.stringify(f, null, 2) + "\n");
}

console.log(`Wrote ${fixtures.length} fixtures to ${OUT_DIR}`);
console.log(
  Object.entries(
    fixtures.reduce((acc, f) => ({ ...acc, [f.category]: (acc[f.category] ?? 0) + 1 }), {})
  )
    .map(([k, v]) => `  ${k}: ${v}`)
    .join("\n")
);
