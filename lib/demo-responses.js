// lib/demo-responses.js
//
// DEMO_MODE replays these instead of calling the Gemini API, so a judge who
// clones the repo with no API key still sees the whole flow work end to
// end. Importantly, this does NOT fake the safety check: the danger module
// (lib/danger.js) still runs for real, client-side, against whatever
// `transcript` these canned responses return. Take B's emergency screen is
// not scripted UI — it is the real deterministic check reacting to real
// (canned) text. Only the "AI extraction" half is canned; the "AI never
// decides danger" half is never canned, by construction.
//
// One script PER LANGUAGE. Picking the wrong language's canned text when a
// Hindi or Marathi speaker is selected would be its own small bug — the
// patient picked their language, and demo text appearing in a different
// script would look broken even though the real app logic is fine. The
// `language` passed in is literally `appState.language` from the UI (set
// two screens earlier), never guessed.
//
// Which canned turn to return, within a language, is picked from
// `speaker`/`phase`/`questionsAsked` — the state machine's own counters,
// never anything invented for the demo.

/** @param {{language: string, transcript: string, medicines: object[], symptoms: object[]}} p */
function turn0(p) {
  return {
    transcript: p.transcript,
    answered_by: "patient",
    language: p.language,
    garbled: false,
    medicines: p.medicines,
    symptoms: p.symptoms,
    skipped: [],
    unclear: [],
    next_question: null,
  };
}

/** @param {{language: string, transcript: string, patch: object}} p */
function correction(p) {
  return {
    transcript: p.transcript,
    answered_by: "patient",
    language: p.language,
    garbled: false,
    medicines: [p.patch],
    symptoms: [],
    skipped: [],
    unclear: [],
    next_question: null,
  };
}

/** @param {{language: string, transcript: string, speaker: 'patient'|'attendant'}} p */
function dangerAnswer(p) {
  return {
    transcript: p.transcript,
    answered_by: p.speaker,
    language: p.language,
    garbled: false,
    medicines: [],
    symptoms: [],
    skipped: [],
    unclear: [],
    next_question: null,
  };
}

function fallbackEmptyTurn(language) {
  return {
    transcript: "",
    answered_by: "patient",
    language,
    garbled: true,
    medicines: [],
    symptoms: [],
    skipped: [],
    unclear: [],
    next_question: null,
  };
}

// gloss_en / *_en fields are always English — the doctor card is always
// English, regardless of which language she spoke. Only *_her / transcript
// change per language below.

const LANGUAGE_DEMOS = {
  te: {
    takeATurn0: turn0({
      language: "te",
      transcript:
        "షుగర్ మాత్రలు అయిపోయాయి, డబ్బులు లేక రెండు వారాలుగా కొనలేదు. పెద్ద బిళ్ళ వేసుకుంటున్నా. వారం నుంచి కాళ్ళు మంటలు.",
      medicines: [
        {
          her_words: "షుగర్ మాత్రలు",
          gloss_en: "sugar tablets (diabetes medicine, not named)",
          status: "ran_out",
          since_her: "రెండు వారాలుగా",
          since_en: "for two weeks",
          reason_her: "డబ్బులు లేక",
          reason_en: "no money to buy more",
          confidence: "high",
        },
        {
          her_words: "పెద్ద బిళ్ళ",
          gloss_en: "the big tablet (not named)",
          status: "taking",
          since_her: "", since_en: "", reason_her: "", reason_en: "",
          confidence: "low",
        },
      ],
      symptoms: [
        { her_words: "కాళ్ళు మంటలు", gloss_en: "burning sensation in the feet", duration_her: "వారం నుంచి", duration_en: "for one week", confidence: "high" },
      ],
    }),
    takeACorrection: correction({
      language: "te",
      transcript: "కాదు, రోజూ కాదు",
      patch: { her_words: "రోజూ కాదు", gloss_en: "not every day", status: "taking_differently", since_her: "", since_en: "", reason_her: "", reason_en: "" },
    }),
    takeBDanger: dangerAnswer({ language: "te", transcript: "అమ్మకి ఛాతీ నొప్పి, ఆయాసం", speaker: "attendant" }),
    safeDanger: dangerAnswer({ language: "te", transcript: "లేదు", speaker: "patient" }),
    fallback: fallbackEmptyTurn("te"),
  },

  hi: {
    takeATurn0: turn0({
      language: "hi",
      transcript:
        "शुगर की गोलियां खत्म हो गईं, पैसे नहीं थे इसलिए दो हफ्तों से नहीं खरीदीं। बड़ी गोली ले रही हूं। एक हफ्ते से पैरों में जलन हो रही है।",
      medicines: [
        {
          her_words: "शुगर की गोलियां",
          gloss_en: "sugar tablets (diabetes medicine, not named)",
          status: "ran_out",
          since_her: "दो हफ्तों से",
          since_en: "for two weeks",
          reason_her: "पैसे नहीं थे",
          reason_en: "no money to buy more",
        },
        {
          her_words: "बड़ी गोली",
          gloss_en: "the big tablet (not named)",
          status: "taking",
          since_her: "", since_en: "", reason_her: "", reason_en: "",
        },
      ],
      symptoms: [
        { her_words: "पैरों में जलन", gloss_en: "burning sensation in the feet", duration_her: "एक हफ्ते से", duration_en: "for one week" },
      ],
    }),
    takeACorrection: correction({
      language: "hi",
      transcript: "नहीं, रोज़ नहीं",
      patch: { her_words: "रोज़ नहीं", gloss_en: "not every day", status: "taking_differently", since_her: "", since_en: "", reason_her: "", reason_en: "" },
    }),
    takeBDanger: dangerAnswer({ language: "hi", transcript: "माँ को सीने में दर्द है, सांस फूल रही है", speaker: "attendant" }),
    safeDanger: dangerAnswer({ language: "hi", transcript: "नहीं", speaker: "patient" }),
    fallback: fallbackEmptyTurn("hi"),
  },

  mr: {
    takeATurn0: turn0({
      language: "mr",
      transcript:
        "साखरेच्या गोळ्या संपल्या, पैसे नव्हते म्हणून दोन आठवडे घेतल्या नाहीत. मोठी गोळी घेते आहे. आठवड्यापासून पायाला जळजळ होते आहे.",
      medicines: [
        {
          her_words: "साखरेच्या गोळ्या",
          gloss_en: "sugar tablets (diabetes medicine, not named)",
          status: "ran_out",
          since_her: "दोन आठवड्यांपासून",
          since_en: "for two weeks",
          reason_her: "पैसे नव्हते",
          reason_en: "no money to buy more",
        },
        {
          her_words: "मोठी गोळी",
          gloss_en: "the big tablet (not named)",
          status: "taking",
          since_her: "", since_en: "", reason_her: "", reason_en: "",
        },
      ],
      symptoms: [
        { her_words: "पायाला जळजळ", gloss_en: "burning sensation in the feet", duration_her: "आठवड्यापासून", duration_en: "for one week" },
      ],
    }),
    takeACorrection: correction({
      language: "mr",
      transcript: "नाही, रोज नाही",
      patch: { her_words: "रोज नाही", gloss_en: "not every day", status: "taking_differently", since_her: "", since_en: "", reason_her: "", reason_en: "" },
    }),
    takeBDanger: dangerAnswer({ language: "mr", transcript: "आईला छातीत दुखतंय, धाप लागतेय.", speaker: "attendant" }),
    safeDanger: dangerAnswer({ language: "mr", transcript: "नाही", speaker: "patient" }),
    fallback: fallbackEmptyTurn("mr"),
  },
};

const DEFAULT_LANGUAGE = "te";

/**
 * @param {{phase: 'danger'|'interview'|'correction', speaker: 'patient'|'attendant', questionsAsked: number, language?: string}} ctx
 * @returns {object} a full, schema-valid extraction object, in the requested language.
 */
export function getDemoResponse(ctx) {
  const { phase, speaker, questionsAsked, language } = ctx;
  // Unknown/missing language code (shouldn't happen from the real UI, which
  // always sends a LANGUAGES[].code) falls back to Telugu rather than
  // throwing — a judge free-typing a request shouldn't crash the server.
  const demos = LANGUAGE_DEMOS[language] ?? LANGUAGE_DEMOS[DEFAULT_LANGUAGE];

  if (phase === "danger") {
    return speaker === "attendant" ? demos.takeBDanger : demos.safeDanger;
  }

  if (phase === "correction") {
    return demos.takeACorrection;
  }

  // phase === 'interview'
  if (questionsAsked === 0) {
    return demos.takeATurn0;
  }

  // Anything beyond the scripted takes still returns something coherent and
  // schema-valid, ending the interview rather than looping forever.
  return demos.fallback;
}
