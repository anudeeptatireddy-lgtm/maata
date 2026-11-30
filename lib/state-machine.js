// lib/state-machine.js
//
// The intake conversation as a pure reducer: (state, event) -> state. No DOM,
// no fetch, no setTimeout in here — that's what makes it importable from
// both the browser (public/app.js, as a plain ES module, no bundler needed)
// and from Node tests. One definition of "what happens next", never two.
//
// States, matching the diagram in the PRD exactly:
//   language -> patientDetails -> speaker -> danger -> interview <-> readback -> summary -> card
//                                                 \-> emergency (terminal, deterministic)
//                                        readback -> typing (mic failed twice) -> interview
//
// patientDetails is a plain form (name, age, patient ID, doctor to see) —
// not voice-extracted like medicines/symptoms, since these need to be
// exact, not interpreted. See "SUBMIT_PATIENT_DETAILS" below.
//
// The only hard rule enforced HERE, in code, regardless of what the model's
// next_question says: never more than MAX_QUESTIONS interview turns.

export const MAX_QUESTIONS = 4;
export const MAX_CONSECUTIVE_FAILURES = 2;

/**
 * @returns the initial state, before any input.
 */
export function createInitialState() {
  return {
    screen: "language",
    language: null,
    patientName: null,
    patientAge: null,
    patientId: null,
    doctorToVisit: null,
    speaker: null,
    questionsAsked: 0,
    items: [], // confirmed + pending medicines/symptoms, flattened for read-back
    readbackQueue: [], // indices into `items` awaiting confirmation this turn
    readbackIndex: 0,
    consecutiveFailures: 0,
    nextQuestion: null,
    danger: null,
    skipped: [],
    unclear: [],
    transcriptLog: [], // {speaker, text, at} — kept only in memory, for this session
    previousScreen: null, // where MANUAL_EMERGENCY was triggered from, so BACK_FROM_EMERGENCY can return there
  };
}

/**
 * Should the interview keep going, independent of anything the model said?
 * This is the state-machine-level cap described in the PRD: "The cap of four
 * is enforced in the state machine, not trusted to the model."
 * @param {number} questionsAsked
 * @param {{type?: string}|null} nextQuestion
 * @returns {boolean}
 */
export function shouldContinueInterview(questionsAsked, nextQuestion) {
  if (questionsAsked >= MAX_QUESTIONS) return false;
  return nextQuestion != null;
}

/**
 * Flattens a model extraction's medicines[] and symptoms[] into one list of
 * read-back items, each tagged with its kind and original index so a
 * correction can be written back to the right place.
 * @param {{medicines?: any[], symptoms?: any[]}} extraction
 */
export function toReadbackItems(extraction) {
  const items = [];
  (extraction?.medicines ?? []).forEach((m, i) => {
    items.push({ kind: "medicine", sourceIndex: i, confirmed: false, ...m });
  });
  (extraction?.symptoms ?? []).forEach((s, i) => {
    items.push({ kind: "symptom", sourceIndex: i, confirmed: false, ...s });
  });
  return items;
}

/**
 * @param {ReturnType<typeof createInitialState>} state
 * @param {{type: string, [k: string]: any}} event
 */
export function reduce(state, event) {
  switch (event.type) {
    case "SELECT_LANGUAGE":
      return { ...state, language: event.language, screen: "patientDetails" };

    case "SUBMIT_PATIENT_DETAILS":
      // A plain form, not a voice turn — her name, age, patient ID, and
      // which doctor she's here to see need to be exact, not interpreted
      // the way medicines/symptoms are. `event.details` is
      // {patientName, patientAge, patientId, doctorToVisit}.
      return { ...state, ...event.details, screen: "speaker" };

    case "SELECT_SPEAKER":
      return { ...state, speaker: event.speaker, screen: "danger" };

    case "DANGER_RESULT": {
      // event.result is a lib/danger.js DangerResult
      if (event.result.status === "emergency") {
        return { ...state, danger: event.result, screen: "emergency" };
      }
      if (event.result.status === "reask") {
        // stay on the danger screen; the UI re-asks the same fixed prompt
        return { ...state, danger: event.result, screen: "danger" };
      }
      return { ...state, danger: event.result, screen: "interview" };
    }

    case "MANUAL_EMERGENCY":
      // The persistent side button: a direct human request to see the 108
      // screen, reachable from ANY screen, not a detection. It is never
      // trusted the way a real DANGER_RESULT is — state.danger.manual marks
      // it so the UI can show "you asked for this" instead of a list of
      // matched symptom stems that were never actually matched.
      return {
        ...state,
        previousScreen: state.screen === "emergency" ? state.previousScreen : state.screen,
        screen: "emergency",
        danger: { status: "emergency", matchedStems: [], matchedLabels: [], hasNegation: false, empty: false, manual: true },
      };

    case "BACK_FROM_EMERGENCY":
      // A REAL detection always re-asks the danger question on the way out
      // — the PRD's own explicit design, never silently resuming mid-interview
      // after a true danger signal. A MANUAL (panel-button) visit has no such
      // question to re-ask, so it returns to wherever the person actually
      // was — mid-interview, mid-readback, wherever — since nothing about
      // their intake was actually interrupted by a real danger finding.
      if (state.danger?.manual) {
        return { ...state, screen: state.previousScreen || "interview", danger: null, previousScreen: null };
      }
      return { ...state, screen: "danger", danger: null };

    case "EXTRACTION_RECEIVED": {
      const newItems = toReadbackItems(event.data);
      const startIndex = state.items.length;
      const items = [...state.items, ...newItems];
      const readbackQueue = newItems.map((_, i) => startIndex + i);
      const skipped = [...state.skipped, ...(event.data.skipped ?? [])];
      const unclear = [...state.unclear, ...(event.data.unclear ?? [])];
      if (readbackQueue.length === 0) {
        // nothing new extracted this turn (e.g. a pure "I don't know") —
        // go straight to the next interview question or wrap up.
        return advanceAfterReadback({
          ...state,
          items,
          skipped,
          unclear,
          questionsAsked: state.questionsAsked + 1,
          nextQuestion: event.data.next_question ?? null,
          consecutiveFailures: 0,
        });
      }
      return {
        ...state,
        items,
        skipped,
        unclear,
        readbackQueue,
        readbackIndex: 0,
        questionsAsked: state.questionsAsked + 1,
        nextQuestion: event.data.next_question ?? null,
        consecutiveFailures: 0,
        screen: "readback",
      };
    }

    case "CONFIRM_ITEM": {
      const idx = state.readbackQueue[state.readbackIndex];
      // first_try: PRD's north-star metric, logged per item — true only
      // when it was accepted without ever going through CORRECT_ITEM first.
      const items = state.items.map((it, i) => (i === idx ? { ...it, confirmed: true, firstTry: true } : it));
      const nextReadbackIndex = state.readbackIndex + 1;
      if (nextReadbackIndex < state.readbackQueue.length) {
        return { ...state, items, readbackIndex: nextReadbackIndex };
      }
      return advanceAfterReadback({ ...state, items });
    }

    case "CORRECT_ITEM": {
      // A correction re-extracts just this one item; caller supplies the
      // patched fields once the follow-up round trip returns.
      const idx = state.readbackQueue[state.readbackIndex];
      const items = state.items.map((it, i) => (i === idx ? { ...it, ...event.patch, confirmed: true, firstTry: false } : it));
      const nextReadbackIndex = state.readbackIndex + 1;
      if (nextReadbackIndex < state.readbackQueue.length) {
        return { ...state, items, readbackIndex: nextReadbackIndex };
      }
      return advanceAfterReadback({ ...state, items });
    }

    case "GO_TO_TYPING":
      // The PRD is explicit that the text box is "a first-class path, ...
      // in the demo on purpose", not only a two-failure fallback — so it is
      // reachable voluntarily at any time from danger or interview, with no
      // failure penalty.
      return { ...state, screen: "typing" };

    case "MIC_FAILED": {
      const consecutiveFailures = state.consecutiveFailures + 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        return { ...state, consecutiveFailures, screen: "typing" };
      }
      return { ...state, consecutiveFailures };
    }

    case "TYPED_ANSWER":
      // a typed answer rejoins the interview exactly like a spoken one once
      // it comes back from /api/extract — caller dispatches EXTRACTION_RECEIVED next.
      return { ...state, consecutiveFailures: 0, screen: state.screen === "typing" ? "interview" : state.screen };

    case "GO_TO_CARD":
      return { ...state, screen: "card" };

    case "RESET":
      return createInitialState();

    default:
      return state;
  }
}

/**
 * After a read-back queue is fully confirmed, decide: more interview, or
 * summary. This is where MAX_QUESTIONS is actually enforced for the UI.
 */
function advanceAfterReadback(state) {
  if (shouldContinueInterview(state.questionsAsked, state.nextQuestion)) {
    return { ...state, screen: "interview" };
  }
  return { ...state, screen: "summary" };
}
