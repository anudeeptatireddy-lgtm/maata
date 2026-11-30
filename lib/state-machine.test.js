import { test } from "node:test";
import assert from "node:assert/strict";
import { createInitialState, reduce, shouldContinueInterview, MAX_QUESTIONS } from "./state-machine.js";

function extraction(overrides = {}) {
  return {
    transcript: "",
    answered_by: "patient",
    language: "te",
    garbled: false,
    medicines: [],
    symptoms: [],
    skipped: [],
    unclear: [],
    next_question: null,
    ...overrides,
  };
}

test("the cap is enforced regardless of what the model says", () => {
  assert.equal(shouldContinueInterview(3, { type: "open", item: "x", text: "..." }), true);
  assert.equal(shouldContinueInterview(4, { type: "open", item: "x", text: "..." }), false, "4 questions already asked must stop even if next_question is non-null");
  assert.equal(shouldContinueInterview(1, null), false, "a null next_question stops regardless of count");
});

test("full happy path: language -> patientDetails -> speaker -> danger clear -> interview -> readback -> summary -> card", () => {
  let s = createInitialState();
  assert.equal(s.screen, "language");

  s = reduce(s, { type: "SELECT_LANGUAGE", language: "te" });
  assert.equal(s.screen, "patientDetails");

  s = reduce(s, { type: "SUBMIT_PATIENT_DETAILS", details: { patientName: "Lakshmamma", patientAge: "68", patientId: null, doctorToVisit: "General Medicine" } });
  assert.equal(s.screen, "speaker");
  assert.equal(s.patientName, "Lakshmamma");

  s = reduce(s, { type: "SELECT_SPEAKER", speaker: "patient" });
  assert.equal(s.screen, "danger");

  s = reduce(s, { type: "DANGER_RESULT", result: { status: "clear", matchedStems: [], matchedLabels: [], hasNegation: false, empty: false } });
  assert.equal(s.screen, "interview");

  s = reduce(s, {
    type: "EXTRACTION_RECEIVED",
    data: extraction({
      medicines: [{ her_words: "పెద్ద బిళ్ళ", gloss_en: "big tablet (not named)", status: "taking", since_her: "", since_en: "", reason_her: "", reason_en: "" }],
      next_question: null,
    }),
  });
  assert.equal(s.screen, "readback");
  assert.equal(s.items.length, 1);
  assert.equal(s.questionsAsked, 1);

  s = reduce(s, { type: "CONFIRM_ITEM" });
  assert.equal(s.screen, "summary", "next_question was null, so after confirming the only item we go to summary");
  assert.equal(s.items[0].confirmed, true);

  s = reduce(s, { type: "GO_TO_CARD" });
  assert.equal(s.screen, "card");
});

test("danger result 'emergency' jumps straight to the emergency screen from anywhere in the danger step", () => {
  let s = createInitialState();
  s = reduce(s, { type: "SELECT_LANGUAGE", language: "te" });
  s = reduce(s, { type: "SUBMIT_PATIENT_DETAILS", details: { patientName: "Test", patientAge: null, patientId: null, doctorToVisit: null } });
  s = reduce(s, { type: "SELECT_SPEAKER", speaker: "attendant" });
  s = reduce(s, { type: "DANGER_RESULT", result: { status: "emergency", matchedStems: ["chest pain"], matchedLabels: ["chest pain"], hasNegation: false, empty: false } });
  assert.equal(s.screen, "emergency");
});

test("danger result 'reask' stays on the danger screen, never silently proceeds", () => {
  let s = createInitialState();
  s = reduce(s, { type: "SELECT_LANGUAGE", language: "te" });
  s = reduce(s, { type: "SUBMIT_PATIENT_DETAILS", details: { patientName: "Test", patientAge: null, patientId: null, doctorToVisit: null } });
  s = reduce(s, { type: "SELECT_SPEAKER", speaker: "patient" });
  s = reduce(s, { type: "DANGER_RESULT", result: { status: "reask", matchedStems: ["ఆయాసం"], matchedLabels: ["breathlessness"], hasNegation: true, empty: false } });
  assert.equal(s.screen, "danger");
});

test("leaving the emergency screen always re-asks the danger question", () => {
  let s = createInitialState();
  s = reduce(s, { type: "DANGER_RESULT", result: { status: "emergency", matchedStems: [], matchedLabels: [], hasNegation: false, empty: false } });
  assert.equal(s.screen, "emergency");
  s = reduce(s, { type: "BACK_FROM_EMERGENCY" });
  assert.equal(s.screen, "danger");
  assert.equal(s.danger, null);
});

test("interview loops back from readback when next_question is still open, and stops at the hard cap", () => {
  let s = createInitialState();
  s.screen = "interview";

  // Simulate 4 rounds, each with one item and a non-null next_question except the last.
  for (let round = 1; round <= MAX_QUESTIONS; round++) {
    const isLast = round === MAX_QUESTIONS;
    s = reduce(s, {
      type: "EXTRACTION_RECEIVED",
      data: extraction({
        medicines: [{ her_words: `item ${round}`, gloss_en: `item ${round} (not named)`, status: "taking", since_her: "", since_en: "", reason_her: "", reason_en: "" }],
        // the model KEEPS asking even past the cap — the cap must win anyway
        next_question: { type: "open", item: "more", text: "..." },
      }),
    });
    assert.equal(s.questionsAsked, round);
    assert.equal(s.screen, "readback");
    s = reduce(s, { type: "CONFIRM_ITEM" });
    if (isLast) {
      assert.equal(s.screen, "summary", `round ${round}: model said keep going, but the cap of ${MAX_QUESTIONS} must force summary`);
    } else {
      assert.equal(s.screen, "interview", `round ${round}: should loop back for another question`);
    }
  }
  assert.equal(s.items.length, MAX_QUESTIONS);
});

test("two consecutive mic failures fall through to typing, not before", () => {
  let s = createInitialState();
  s.screen = "interview";
  s = reduce(s, { type: "MIC_FAILED" });
  assert.equal(s.screen, "interview", "one failure should not yet fall back to typing");
  assert.equal(s.consecutiveFailures, 1);
  s = reduce(s, { type: "MIC_FAILED" });
  assert.equal(s.screen, "typing");
  assert.equal(s.consecutiveFailures, 2);
});

test("a successful extraction resets the consecutive-failure counter", () => {
  let s = createInitialState();
  s = reduce(s, { type: "MIC_FAILED" });
  assert.equal(s.consecutiveFailures, 1);
  s = reduce(s, { type: "EXTRACTION_RECEIVED", data: extraction({ next_question: null }) });
  assert.equal(s.consecutiveFailures, 0);
});

test("correcting an item keeps it confirmed with patched fields, and still advances the queue", () => {
  let s = createInitialState();
  s = reduce(s, {
    type: "EXTRACTION_RECEIVED",
    data: extraction({
      medicines: [{ her_words: "పెద్ద బిళ్ళ", gloss_en: "big tablet (not named)", status: "taking", since_her: "", since_en: "", reason_her: "", reason_en: "" }],
      next_question: null,
    }),
  });
  s = reduce(s, { type: "CORRECT_ITEM", patch: { status: "taking_differently" } });
  assert.equal(s.items[0].status, "taking_differently");
  assert.equal(s.items[0].confirmed, true);
  assert.equal(s.screen, "summary");
});

test("skipped and unclear accumulate across turns instead of overwriting", () => {
  let s = createInitialState();
  s = reduce(s, { type: "EXTRACTION_RECEIVED", data: extraction({ skipped: ["duration of foot burning"], next_question: { type: "open", item: "x", text: ".." } }) });
  s = reduce(s, { type: "EXTRACTION_RECEIVED", data: extraction({ unclear: ["whether she ran out or just stopped"], next_question: null }) });
  assert.deepEqual(s.skipped, ["duration of foot burning"]);
  assert.deepEqual(s.unclear, ["whether she ran out or just stopped"]);
});

// --- the persistent side emergency button (a manual override, not a detection) ---

test("MANUAL_EMERGENCY jumps to the emergency screen from anywhere, and is marked manual", () => {
  for (const startScreen of ["language", "speaker", "interview", "readback", "summary", "card", "typing"]) {
    let s = { ...createInitialState(), screen: startScreen };
    s = reduce(s, { type: "MANUAL_EMERGENCY" });
    assert.equal(s.screen, "emergency", `from ${startScreen}`);
    assert.equal(s.danger.manual, true, `from ${startScreen}`);
    assert.equal(s.danger.matchedStems.length, 0, `manual trigger must not claim matched stems (from ${startScreen})`);
  }
});

test("leaving a MANUAL emergency returns to wherever the person actually was, not the danger screen", () => {
  let s = { ...createInitialState(), screen: "interview", questionsAsked: 2 };
  s = reduce(s, { type: "MANUAL_EMERGENCY" });
  assert.equal(s.screen, "emergency");
  s = reduce(s, { type: "BACK_FROM_EMERGENCY" });
  assert.equal(s.screen, "interview", "a manual visit must not force a return to the danger re-ask");
  assert.equal(s.questionsAsked, 2, "nothing about the in-progress interview was touched");
  assert.equal(s.danger, null);
});

test("leaving a REAL (non-manual) emergency still always re-asks the danger question, unchanged", () => {
  let s = createInitialState();
  s = reduce(s, { type: "DANGER_RESULT", result: { status: "emergency", matchedStems: ["chest pain"], matchedLabels: ["chest pain"], hasNegation: false, empty: false } });
  assert.equal(s.screen, "emergency");
  assert.equal(s.danger.manual, undefined);
  s = reduce(s, { type: "BACK_FROM_EMERGENCY" });
  assert.equal(s.screen, "danger");
});

test("the side button pressed twice in a row (no back in between) does not lose the original previousScreen", () => {
  let s = { ...createInitialState(), screen: "readback" };
  s = reduce(s, { type: "MANUAL_EMERGENCY" });
  assert.equal(s.previousScreen, "readback");
  s = reduce(s, { type: "MANUAL_EMERGENCY" }); // pressed again while already on the emergency screen
  assert.equal(s.previousScreen, "readback", "a second press from the emergency screen itself must not overwrite previousScreen with 'emergency'");
});

test("SUBMIT_PATIENT_DETAILS stores the form fields and advances to speaker", () => {
  let s = createInitialState();
  s = reduce(s, { type: "SELECT_LANGUAGE", language: "te" });
  assert.equal(s.screen, "patientDetails");

  s = reduce(s, {
    type: "SUBMIT_PATIENT_DETAILS",
    details: { patientName: "Lakshmamma", patientAge: "68", patientId: "OPD-4821", doctorToVisit: "General Medicine" },
  });
  assert.equal(s.screen, "speaker");
  assert.equal(s.patientName, "Lakshmamma");
  assert.equal(s.patientAge, "68");
  assert.equal(s.patientId, "OPD-4821");
  assert.equal(s.doctorToVisit, "General Medicine");
});

test("RESET clears patient details along with everything else", () => {
  let s = createInitialState();
  s = reduce(s, { type: "SELECT_LANGUAGE", language: "te" });
  s = reduce(s, { type: "SUBMIT_PATIENT_DETAILS", details: { patientName: "Test", patientAge: "70", patientId: null, doctorToVisit: null } });
  s = reduce(s, { type: "RESET" });
  assert.equal(s.screen, "language");
  assert.equal(s.patientName, null);
  assert.equal(s.patientAge, null);
});
