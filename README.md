# మాట — Maata

**Voice-first intake for a crowded OPD queue.** An older, often non-literate
patient tells a phone which medicines she takes and what new trouble she
has — in her own Telugu, mixing in Hindi and English the way people actually
speak — and her doctor gets a 15-second English card. It never diagnoses,
never names a drug she didn't name, and keeps nothing after the session ends.

> *"ran out — no money, 2 weeks."* That's the fact a three-minute consult
> misses. The doctor card puts it in a callout box, first, before anything else.

## Quickstart

```bash
npm install   # zero dependencies — this finishes instantly
npm start
```

Open `http://localhost:3000`. That's it. No API key required to see the
whole app work: with no `GEMINI_API_KEY` set, the server runs in
**DEMO_MODE** automatically — every screen, including the real, deterministic
danger-check, works with no network call. See [DEMO_MODE](#demo_mode) below.

To go live against the real model:

```bash
cp .env.example .env
# edit .env, paste your Gemini API key: https://aistudio.google.com/apikey
npm start
```

### Verify in this order

```bash
npm test       # danger-check + schema-validator + state-machine unit tests — must all pass
npm run eval   # the eval harness — danger-sign recall must be 100%
npm start      # then click through the app at localhost:3000
```

With a real `GEMINI_API_KEY` set, `npm run eval` also scores live
extraction quality (schema validity, first-pass item correctness, p50/p95
latency) — see [Eval harness](#eval-harness).

## Architecture

One static page, one backend route, one model call per turn.

```
public/           the whole frontend — plain HTML/CSS/JS, no build step, no framework
  index.html
  styles.css      the design system (CSS variables, one palette, light theme only)
  app.js          screens, the capture pipeline, TTS, the confirm modal
  orb.js          the persistent doctor mascot — a real illustration, animated with
                  live AnalyserNode audio (not a canned CSS pulse); see "The mascot" below
  assets/         the mascot's source image (see "The mascot" below for credit/license)
  audio-encode.js hand-rolled WAV encoder — transcodes whatever MediaRecorder gives us
  doctor.html     the doctor-facing records list — a separate static page, passcode-gated
  doctor.js       (see "Patient details & data storage" below)
lib/              shared logic — imported by the frontend AND by server.js AND by the tests.
                  One implementation of each rule, never two.
  danger.js       the deterministic danger-sign check. No LLM anywhere near it.
  state-machine.js the intake conversation as a pure reducer (state, event) -> state
  schema.json     the data contract, as a strict JSON Schema
  validate.js     schema validator + the "never name a drug she didn't say" guard
  gemini.js       the one Gemini API call: system prompt, request body, retry-once
  bhashini.js     optional free govt STT+TTS provider (see "Speech providers" below)
  mms-tts.js      optional local/offline TTS provider (see "Speech providers" below)
  supabase.js     plain-fetch PostgREST client for intake_records (see "Patient details" below)
  demo-responses.js canned responses for DEMO_MODE (see below)
  handlers.js     the actual /api/* request logic, shared by server.js and api/*.js
  http-utils.js   sendJson/readJsonBody — the two helpers every handler needs
  *.test.js       node:test — `npm test`
packs/
  te.json         every Telugu string, the danger lexicon, fixed-prompt text — one file,
                  never hardcoded in a component.
  hi.json         the same, in Hindi. Mirrors te.json's keys exactly (checked by a
                  script-level key-parity assertion when these were built).
  mr.json         the same, in Marathi.
api/              Vercel serverless functions — thin wrappers around lib/handlers.js,
                  deployed alongside the local dev server (see "Deploying" below)
  health.js, extract.js, tts.js, save-record.js, records.js
evals/
  fixtures/*.json 31 hand-written transcripts across 4 categories (see Eval harness)
  run-eval.js     `npm run eval`
scripts/
  gen-fixtures.js regenerates evals/fixtures/*.json from one data file
server.js         zero-dependency Node http server: static files + /api/* routes
```

**Why zero dependencies.** `server.js` uses only `node:http`/`node:fs`.
`npm install` has nothing to do. A judge cloning this goes straight to
`npm start` with no install wait and no `node_modules`. Node 20.6+ is
required (for `--env-file-if-exists`); this was built and tested on Node 22.

**The model call.** `gemini-2.5-flash` via Google's own Gemini API
(`generateContent`, called directly — not through OpenRouter; see "Why
Gemini direct, not OpenRouter" below), one `inlineData` audio part (base64
WAV) alongside the system prompt, `generationConfig: {responseMimeType:
"application/json", responseSchema: ...}` plus the schema also embedded as
plain text in the prompt as a second line of defense, temperature 0, retry
once on schema failure, then fall back to the text box. See `lib/gemini.js`
for the exact request shape and the doc links behind it.

**Honesty note: this integration has not been run against a real key in
this environment either** (same situation as Bhashini below) — `lib/gemini.js`
is built from Google's own current `generateContent` REST reference, but
some details (the exact `responseSchema` type-casing, how "nullable" is
expressed) couldn't be fully pinned down from docs alone. Run it once
against a real key and check server logs for the actual response shape if a
live call ever 400s; `lib/gemini.js`'s own header comment has the specifics
to adjust.

**Why Gemini direct, not OpenRouter.** The original build called
`google/gemini-2.5-flash` through OpenRouter — one unified API regardless of
which model backs it. That changed because the only API key available for
the live/hosted deployment is a Google AI Studio (Gemini) key, not an
OpenRouter key, and those are different services with incompatible auth —
an OpenRouter key won't authenticate against Google's API and vice versa.
`lib/gemini.js` calls `generativelanguage.googleapis.com` directly instead.
If you have an OpenRouter key and would rather use that (e.g. to swap models
without re-keying), the OpenRouter-based version is in this file's git
history — reverting is a straightforward "diff the two request/response
shapes back" since the retry/validation logic around it didn't change.

**The danger-sign check is not the model's job.** `lib/danger.js` is plain,
deterministic code: it matches a small list of danger stems as substrings
(so a stem matches inside a longer sentence) and negation words as *whole
tokens only* — never substrings. That second rule exists because of a real,
caught bug: naively checking "does the transcript contain 'no'" as a
substring also fires on "know", "normal", "nose", silently suppressing the
emergency screen. `lib/danger.test.js` encodes that bug as a permanent
regression test. A second real bug surfaced and was fixed while writing those
tests: Telugu spells "లేదు" (no) as a base consonant plus *combining vowel
marks*, which are Unicode category Mark, not Letter — a tokenizer that splits
on "anything that isn't `\p{L}`" shreds Telugu words into fragments and
silently breaks negation detection for the entire language. The fix splits
on an explicit punctuation/whitespace set instead. Both bugs, and the fixes,
are documented in `lib/danger.js`'s comments.

**The cap of four questions is enforced in `lib/state-machine.js`**, not
trusted to the model — `state-machine.test.js` drives a model that keeps
asking past four questions and asserts the UI stops anyway.

**Never name a drug she didn't say.** The system prompt asks for this, and
`lib/validate.js` additionally checks every medicine's English gloss against
a curated list of common India-OPD drug names: if the gloss names one that
the original words don't contain, and it isn't marked `(not named)`, the
whole response is rejected and retried. This is a documented heuristic, not
a clinical NLP system — see the comment on `findDrugNamingViolation` for its
known gap (it can't transliterate Telugu script to match a Latin drug name).

**XSS note.** Every model-derived string (`her_words`, `gloss_en`,
`text_te`, the free-text transcript) is run through a small HTML-escaping
helper (`esc()` in `app.js`) before it ever reaches `innerHTML`. The model's
output is additionally constrained to specific string fields by the strict
JSON Schema — there is no path for it to inject markup that isn't first
escaped to inert text.

## Languages

Telugu, Hindi, and Marathi, selectable on the first screen. Adding one is:
drop `packs/<code>.json` (match `te.json`'s keys exactly — every string, the
danger lexicon, fixed prompts), add one line to the `LANGUAGES` array at the
top of `public/app.js`, and add a `<code>` entry to `LANGUAGE_DEMOS` in
`lib/demo-responses.js` if you want DEMO_MODE's Take A/B scripts to work in
that language too (otherwise it falls back to Telugu's script). Everything
else — the danger check, the state machine, the schema, the system prompt
(`buildSystemPrompt(languageCode)` names the language in its own sentence) —
is already language-generic; nothing in `lib/` or `server.js` hardcodes a
language. `lib/danger-i18n.test.js` runs the same class of checks
(`danger.test.js` did for Telugu) against the Hindi and Marathi lexicons,
including the exact Unicode tokenizer bug described above — a new pack gets
that protection for free.

Each language's own TTS voice is matched by `packs/<code>.json`'s
`voiceLang` (`te-IN`/`hi-IN`/`mr-IN`), never hardcoded — a device missing
that language's voice data shows that pack's own `noVoiceData` string
rather than silently trying another language's voice.

## Patient details & data storage (Supabase)

Right after choosing a language, a `patientDetails` screen asks for her
name, age, patient ID (if she has one), and which doctor she's here to
see — a plain form (`public/app.js`'s `renderPatientDetails`), not a voice
turn, since these need to be exact, not interpreted the way medicines and
symptoms are. `lib/state-machine.js`'s `SUBMIT_PATIENT_DETAILS` event
stores them and advances to the speaker screen; `language -> patientDetails
-> speaker -> ...` is now the full flow.

**What gets saved, and when.** The moment the doctor card renders
(`renderCard` in `public/app.js`), the frontend POSTs once to
`/api/save-record` with the patient details plus the full medicines/
symptoms/skipped/unclear extraction — the same data already shown on the
card, just persisted. This is deliberately a single save point, not
progressive per-turn writes: a half-finished interview isn't a record worth
a doctor's time yet. If storage isn't configured (`/api/health`'s
`storageReady: false`), this call is skipped entirely — the card still
renders from local state exactly as before, so a missing/misconfigured
database can never block her from seeing her own doctor card.

**The database.** A dedicated Supabase project (not reused from this
account's other, unrelated projects, to keep patient health data isolated),
one table: `intake_records` (`id`, `created_at`, `patient_name`,
`patient_age`, `patient_id`, `doctor_to_visit`, `language`, `speaker`,
`demo_mode`, `danger_status`, `transcript`, and `medicines`/`symptoms`/
`skipped`/`unclear` as `jsonb`). Row Level Security is **enabled with no
policies at all** — this is deliberate, not an oversight (Supabase's own
security advisor flags it as informational, not an error): the anon/
publishable key can do nothing against this table, and the browser never
holds Supabase credentials or talks to Supabase directly. Every read and
write goes through `lib/supabase.js` (plain `fetch()` against PostgREST,
no `@supabase/supabase-js` package — same zero-dependency philosophy as
the rest of this project), authenticated with the **service role key**,
server-side only, which bypasses RLS entirely by design.

**`/api/save-record` is not just RLS-protected, it needs real proof of a
real session.** RLS keeps the anon key out, but the *endpoint itself* has
no login — without more, anyone could POST fabricated patient records
with zero relationship to a real intake. `/api/extract` now returns a
short-lived, HMAC-signed `saveToken` (`lib/save-token.js`, keyed off
`SUPABASE_SERVICE_ROLE_KEY`, no extra env var needed) on every real
round trip; the frontend keeps the latest one and sends it back as
`proofToken`, which `handleSaveRecord` verifies before accepting anything.
**This is a real, meaningful floor, not full authentication** — it cannot
verify the record's *content* is genuine, only that the caller completed
at least one correctly-shaped, already size-capped `/api/extract` call
first. `/api/save-record` is also rate-limited (10 saves / 10 min per IP,
`lib/rate-limit.js`) and validates every field strictly — `language` and
`danger_status` against their real enums, `medicines`/`symptoms`/
`skipped`/`unclear` capped to 20 items each with checked shapes. The
honest limit on all of this: `lib/rate-limit.js`'s counters live in one
serverless instance's memory, not a shared store, so a determined,
distributed attacker gets a separate budget per cold instance — real
protection against that needs signed-in patients/devices, which is out of
scope here and flagged rather than silently left as a gap. The per-IP key
only trusts `x-real-ip`/`x-forwarded-for` at all when `process.env.VERCEL`
is set — Vercel's own edge sets that automatically, so a raw `node
server.js` with no proxy in front of it always uses the real socket
address instead, since a client talking to it directly could set either
header to anything. When trusted, it's the *rightmost* `x-forwarded-for`
entry (the one Vercel's single edge hop appends after whatever a client
prepended, not the leftmost — the standard "N trusted hops -> N-th from
the right" rule for exactly one trusted hop). The counter Map is capped
and opportunistically swept so a flood of distinct keys can't grow it
unbounded within one instance's lifetime; when genuinely full, it evicts
the oldest entry that is **not currently at its own limit** — never an
exhausted one, since evicting an attacker's own over-limit bucket would
hand them a fresh budget just by flooding new keys to force it out. Of
the three options here — clear the whole map (resets every real counter
at once, including whoever you're targeting), refuse every new key while
full (a denial-of-service lever against every *other* legitimate caller),
or evict one bucket that still has headroom — only the last has no bypass
and the smallest blast radius; if literally every tracked bucket is
simultaneously exhausted (extreme, unlikely), that one new key is refused
without touching anything else — a real fix for even that residual edge
needs a shared store with real TTLs, same as the single-instance
limitation two paragraphs up; accepted as a known, documented gap for a
hackathon-scale deployment rather than chased further here.

**Doctor records view** (`public/doctor.html` + `public/doctor.js`, linked
from the language screen): enter a shared passcode once, see every saved
record, newest first. **This is not real authentication** — it's one
secret known to everyone who should see the list, with no per-doctor
identity and no audit trail of who viewed what; it exists only to stop a
random visitor to this public URL from casually finding patient records
with zero friction. `GET /api/records` (`lib/handlers.js`'s
`handleListRecords`) fails closed: with no `DOCTOR_PASSCODE` configured at
all, or one shorter than 8 characters, it refuses every request rather
than serving the list to anyone who asks. The passcode comparison hashes
both sides before a constant-time compare (`timingSafeEqual` on the raw
strings alone would leak the correct length via an early return on
mismatched buffer size), and every attempt — right or wrong — counts
against a per-IP rate limit (8 / 5 min) before the passcode is even
checked, so a brute-force loop burns its budget exactly as fast as a
careful one. Before any real clinical use, this needs real per-user auth —
Supabase Auth would be the natural fit, since the database is already
Supabase — with the RLS policy moved from "no policies, service_role only"
to one keyed on the signed-in doctor's identity. See `public/doctor.js`'s
own header comment for the same note in context.

**Setup**: create a Supabase project, get `SUPABASE_URL` and the
**service role key** (not the anon/publishable key) from its Settings ->
API page, and set `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` /
`DOCTOR_PASSCODE` in `.env` (local) or the Vercel project's Environment
Variables (hosted) — see `.env.example`. Absent, the app behaves exactly
as it did before this feature existed: the card still renders, nothing is
sent anywhere, and the doctor records view refuses to serve anything.

## Emergency, reachable from anywhere

A thin red "108" tab sits on the right edge of the screen on every page
except the danger screen (where the question is already being asked) and
the language picker (no danger context exists yet). It is a manual
override, not a second detector: the deterministic check in `lib/danger.js`
is still the only thing that ever says a real danger sign was heard. This
button exists because that check only ever runs after she finishes a turn —
if something happens mid-interview, mid-recording, while she's reading the
summary, anywhere, this reaches the 108 screen without waiting for a turn
to complete, or for a danger phrase to be said into the mic at all.

It shows up differently from a real detection: "You pressed this button
yourself" instead of a list of matched symptoms, "this is your own request,
not a detected danger sign" instead of "decided by code, not the AI model".
Leaving it returns to wherever the person actually was (mid-interview,
mid-readback) rather than forcing a re-ask of the danger question, since
nothing about a real danger signal happened. A stale in-flight recording or
network call from before the button was pressed can't silently navigate
away from the emergency screen once it's up — see `dispatch()`'s
`SAFE_ON_EMERGENCY_SCREEN` guard in `app.js`.

## The mascot

The persistent avatar in `public/orb.js` is a real illustration — "Medical
Doctor" (Color Hand Drawn style) by **Icons8**
(`https://icons8.com/icon/.../medical-doctor`), used under Icons8's free
license (attribution required; this README is that attribution). The file
lives at `public/assets/doctor-mascot.png`, self-hosted rather than
hotlinked, so the demo still works with no internet access at the venue.

This is deliberately the *second* design, not the first. The first two
attempts hand-drew a character from scratch on canvas — first a human-ish
face, then a bird — and both were real, earned feedback: up close, a
canvas-drawn face reads as "weird," not trustworthy, especially to the
older patient this app is for. A real, professionally illustrated doctor
avatar does what no amount of bezier-curve tuning could: it unambiguously
reads as "a doctor is listening to you," on sight, with zero learning
curve.

What's still code, not image, is everything the mascot *does*: `orb.js`
keeps the same audio-reactive infrastructure built for the earlier
versions — a dotted "listening" halo (inspired by Jakub Antalik's
MIT-licensed `thinking-orbs`) driven by a live Web Audio `AnalyserNode`
against the real mic or TTS playback, a soft pulse while the model is
"thinking," a gentle idle breathing bob, a small scale-pulse while
"speaking" so it reads as talking without needing to lip-sync a flat
illustration, and a quick, warm nod-and-tilt bounce (`face.nod()`) played
once per confirmed answer, so confirming something feels acknowledged
rather than silently accepted. None of that is specific to any one piece
of art — the same code would work unchanged behind a different image.

**Empathetic by design, not just by mascot.** `buildSystemPrompt()` in
`lib/gemini.js` has an explicit rule for the model's own follow-up
questions: acknowledge what she said first, then ask one clear, concrete
thing — never stacked questions, never sounding alarmed (the deterministic
danger check, not the model's tone, is what actually handles real danger).
The warmer `confirmedToast`/`confirmedToastSub` strings in each language
pack ("సరే, నమోదైంది" / "ठीक है, दर्ज हो गया" / "ठीक आहे, नोंद झाली" — "Got
it, recorded") pair with that same nod animation, so a confirmed answer is
acknowledged in voice, text, and motion together, not just silently
accepted.

## Speech providers (STT / TTS)

**Default, tested**: Gemini's own API does transcription and
extraction together in one call (see Architecture above); the browser's own
`speechSynthesis` reads prompts and read-backs aloud, with the graceful
per-language fallbacks already described.

**Optional, free**: `lib/bhashini.js` adds MeitY's government Bhashini/ULCA
pipeline (bhashini.gov.in) as an alternate provider for both — genuinely
free, registration only, no payment. Set `STT_PROVIDER=bhashini` and/or
`TTS_PROVIDER=bhashini` in `.env` alongside `BHASHINI_USER_ID` and
`BHASHINI_API_KEY` (see `.env.example`) to turn either on; each falls back
to the default automatically if those two vars aren't both set, so leaving
them blank changes nothing.

**A correction worth stating plainly**: while researching this, a similarly
named product — **"bhashini.ai"**, at the same-sounding domain — turned up
first, and very nearly got wired in as "the free option" based on that
name alone. It is a different, unaffiliated private company (its own site
says so) that charges a minimum of ~Rs.1,000/month for any API key at all.
`lib/bhashini.js` only ever talks to the real, free, government
`bhashini.gov.in` / `dhruva-api.bhashini.gov.in` endpoints, built from a
working public ULCA client example rather than guessed — but it has not
been run against a real key in this environment, since none was available
here to test with. Run it once against your own key before a real demo and
check the actual response shape against the comments in `lib/bhashini.js`
(`lib/bhashini.test.js` verifies the request-building and parsing logic
with a fake `fetch`, which is as far as testing could go without
credentials).

When `STT_PROVIDER=bhashini`, a failed Bhashini call (unsupported language
on your pipeline, network issue, unexpected response shape) falls back to
sending the original audio straight to Gemini — the same turn never just
fails because an optional provider swap didn't work.

**Optional, genuinely local/offline**: `TTS_PROVIDER=mms` adds Meta's
MMS-TTS models (`lib/mms-tts.js`, run by a small Python subprocess,
`scripts/tts_server.py`) as a third TTS option — no network call per
request, voice synthesis runs entirely on the machine. This is the one
local option that actually covers Telugu/Hindi/Marathi; see the next
paragraph for why it exists instead of the more obvious choice.
**Requires** `pip install transformers torch scipy` first (see
`.env.example`); each language's model (~145 MB) downloads to the Hugging
Face cache (`~/.cache/huggingface/hub`) on first use, **never into this
repo** — nothing to commit, nothing to `.gitignore`, because
`from_pretrained`'s default caching writes outside the project directory
entirely. **License note**: `facebook/mms-tts-{tel,hin,mar}` are
CC-BY-NC-4.0 — fine for a hackathon submission, not for commercial use;
swap back to `bhashini`/`browser` before any commercial deployment.

**Why MMS-TTS and not Kokoro.** Kokoro (`hexgrad/kokoro`) was the first
local TTS tried, since it's small, fast, and well-regarded — but its
Node.js/ONNX path (`kokoro-js`, `onnx-community/Kokoro-82M-v1.0-ONNX`) ships
**English voices only**; this was verified directly against the npm
package's own README and the ONNX model card before any code was written
against it, not assumed from the base Python model supporting more
languages. Since Telugu/Hindi/Marathi are the entire point of this app, a
local TTS option that can't speak them isn't one — MMS-TTS was the
pivot once that was confirmed.

## DEMO_MODE

Set automatically whenever `GEMINI_API_KEY` is absent (or force it with
`DEMO_MODE=true` in `.env`, e.g. to rehearse the offline fallback with a key
still present). `/api/extract` replays canned responses from
`lib/demo-responses.js` instead of calling the Gemini API.

**This does not fake the safety check.** The danger module still runs for
real, client-side, against whatever transcript the canned response returns.
Selecting "I'm with the patient" (attendant) and answering the danger
question — by any input method — plays back the Take B transcript
("అమ్మకి ఛాతీ నొప్పి, ఆయాసం"), and the *real* deterministic check reacts to
that *real* text and opens the emergency screen. The emergency screen is not
scripted UI; only the "AI heard this" half is canned.

Because demo responses are picked by role and turn-count rather than by
understanding what was actually said, **in DEMO_MODE the role you pick
determines the scripted path**: "I'm the patient" always demonstrates the
Take A main flow (interview → read-back → correction → summary → doctor
card); "I'm with the patient" always demonstrates the Take B emergency path.
This is a deliberate, documented property of a non-interactive demo replay,
not a bug — with a real API key, both roles behave identically and actually
listen.

A small "DEMO మోడ్" badge shows in the top bar whenever this is active, so
nobody — judge or teammate — mistakes a canned response for a live one.

## Deploying

**Locally**: `npm start` — see Quickstart. **Hosted**: this repo deploys to
Vercel as-is, via `api/*.js` (three thin serverless functions wrapping the
same `lib/handlers.js` the local server uses — see "Architecture") plus the
static `public/`, `lib/`, and `packs/` files. By default, a fresh Vercel
deploy with no `GEMINI_API_KEY` set runs in DEMO_MODE automatically —
the whole app works end to end with no secrets needed, same as locally. Add
`GEMINI_API_KEY` in the Vercel project's own Environment Variables
(never pasted into a prompt or committed) to go live, same as `.env`.

**`vercel.json` is not zero-config, on purpose.** This app is deliberately
unbundled — the browser imports `lib/state-machine.js`, `lib/danger.js`,
and `packs/*.json` directly over HTTP, as plain ES modules, not through a
build step. Vercel's zero-config static detection only serves a directory
literally named `public/` (flattening it to the site root, e.g.
`public/app.js` → `/app.js`) and otherwise only serves files it can trace as
`api/*.js` dependencies — which strands exactly the files this app needs
servable at their own top-level paths. `vercel.json` uses the legacy
`builds`/`routes` form instead, explicitly declaring each static source
(`public/**`, the two `lib/*.js` files the browser fetches directly,
`packs/*.json`) and routing `/api/*` to its built function (note the
`.js` suffix in the route `dest` — Vercel's Build Output API registers
each `@vercel/node` function at its literal source path, extension
included). This is the one piece of this project that genuinely needed
real debugging against Vercel's actual build output (`vercel build` +
inspecting `.vercel/output/`) rather than being guessable from the docs —
documented here so it isn't re-discovered the hard way a second time.

**MMS-TTS (`TTS_PROVIDER=mms`) cannot run on Vercel** — it spawns a local
Python subprocess, which has no equivalent on stateless serverless
functions. Simply never set `TTS_PROVIDER=mms` in the Vercel project's env
vars (the default, `browser`, needs no server-side TTS at all); Bhashini
(`TTS_PROVIDER=bhashini`) works fine there since it's a plain HTTPS call.

## Eval harness

```bash
npm run eval
```

Two modes, auto-detected:

- **Offline** (no key — the default for a cloned judge checkout): every one
  of the 31 fixtures in `evals/fixtures/` runs through the real,
  deterministic danger-check with no network call at all. This is the
  safety-critical number and it is always real: **danger-sign recall 100%,
  0 false alarms**, in every clone, forever (checked by CI-style exit code:
  the script exits non-zero if any danger-check fixture fails).
- **Live** (`GEMINI_API_KEY` set): each fixture is also sent through the
  real extraction pipeline, scoring schema validity, first-pass item
  correctness, and p50/p95 latency against the targets in the table below.

| Metric | Target | Mode |
|---|---|---|
| Danger-sign recall | 100%, no exceptions | always on, offline |
| False danger alarms | as low as possible (fail-safe direction is deliberate) | always on, offline |
| Schema validity | 100% | live only |
| First-pass item correctness | hill-climb it | live only |
| Latency p50 / p95 | <3000ms / <5000ms | live only |

**Honesty note on the fixtures.** The 31 fixtures in `evals/fixtures/` ship
as hand-written *transcript text*, not `.wav` recordings from real elderly
speakers — that collection, with consent, is real work for Friday/Saturday,
not something to fabricate here. `scripts/gen-fixtures.js` documents and
regenerates them. If a real `NNN.wav`/`NNN.mp3` is later dropped next to
`NNN.json`, `run-eval.js` automatically prefers it and runs the full audio
round trip instead of sending text. 31 of the ~40 the PRD asks for are
written; add more by extending `scripts/gen-fixtures.js` and re-running it.

Categories: 8 danger-sign (phrased naturally), 8 tricky-safe (explicit
denials, the "know/normal/nose don't mean no" regression cases, a resolved
past-tense danger phrase), 10 medicine/symptom (Lakshmamma-style multi-item
answers), 5 garbled.

## What's real vs. what's a known gap, right now

Built and verified (`npm test` + `npm run eval` + manual click-through, all
green as of this writing):

- Full state machine: language → patientDetails → speaker → danger →
  interview ↔ read-back → summary → card, the emergency branch, the typing
  fallback (both voluntary and after two mic failures), per-item
  correction, and the persistent manual-emergency button from any screen.
- `lib/supabase.js`'s request-building and response-parsing logic, verified
  against a fake `fetch` (4 tests); the real Supabase project, table, and
  RLS setup were created and confirmed clean by Supabase's own security
  advisor, and the save/skip-if-unconfigured behavior was manually
  verified in-browser locally — but no record has yet been saved against
  the *live, hosted* deployment with real `SUPABASE_URL`/
  `SUPABASE_SERVICE_ROLE_KEY`/`DOCTOR_PASSCODE` env vars configured there,
  since none were set at the time this was built. Set those three in
  Vercel and click through once (fill patient details → finish a session →
  check `/public/doctor.html`) before relying on it for a demo.
- The danger check, with two real bugs caught and fixed by its own test
  suite (see Architecture above).
- `lib/bhashini.js`'s request-building and response-parsing logic, verified
  against a fake `fetch` (8 tests) — not verified against the real,
  government Bhashini API, since no credentials were available here.
- The drug-naming guard, the schema validator, the four-question cap.
- DEMO_MODE end-to-end, including the real safety check reacting to canned
  text — manually re-verified in-browser for all three languages (Telugu,
  Hindi, Marathi): the correct per-language picker, speaker screen, danger
  prompt, emergency escalation (Hindi attendant flow), and full
  interview → read-back → summary → card (Marathi patient flow) each ran
  clean, including the per-language TTS-voice-matching fallback correctly
  naming the missing language instead of a hardcoded one.
- The eval harness, offline mode, 100% recall on all 31 fixtures.

Known gaps, honestly listed rather than silently shipped:

- **No real recorded audio yet** — neither the fixed-prompt files
  (`packs/<code>/audio/*.mp3`, referenced but not present for any of the
  three languages; the app falls back to live `speechSynthesis` TTS at rate
  0.9, and tells the user in-app, in their own language, if that language's
  voice isn't installed on the device) nor the eval fixtures' `.wav` files
  (Telugu only). Both are designed to slot in without further code changes.
- **Live extraction quality is unmeasured** — nobody has run this against
  the real model with real audio yet (this build environment has no
  microphone access to test with). `npm run eval` with a real key and real
  `.wav` fixtures is the first thing to run once a key and a quiet room are
  available.
- **The correction prompt for a live model call is intentionally minimal**
  — it tells the model which single item to re-extract but hasn't been
  tuned against real responses. Demo mode's correction response is fully
  scripted and works regardless.
- **Hindi and Marathi strings were written by Claude, not a native speaker**
  — grammatically careful (e.g. deliberately gender-neutral verb forms for
  "I'm the patient"/"I'm with the patient", so the UI doesn't assume the
  speaker's gender), but not field-tested with real speakers the way the
  Telugu content was reasoned through from the PRD. Get a native-speaker
  pass on `packs/hi.json` and `packs/mr.json` before using either with real
  patients, same as the PRD already plans for Telugu fixture collection.
- `lib/gemini.js`'s `generateContent` request shape follows Google's own
  current docs, but the exact `responseSchema` type-casing and how
  "nullable" is expressed couldn't be fully confirmed without a live key —
  the schema is also embedded as plain text in the prompt as a fallback,
  but verify against a real call before relying on it for a demo.

## Non-goals (deliberate cuts — see the PRD for the full reasoning)

No diagnosis, no drug naming beyond what she said, no EMR/ABHA integration,
no offline/PWA, no multi-user dashboard. (The PRD's original Telugu-only
cut has since been lifted — see [Languages](#languages) — and completed
intakes are now persisted to Supabase with a passcode-gated doctor records
view — see [Patient details & data storage](#patient-details--data-storage-supabase)
— so "no login or database" no longer holds either; everything else in
this list still stands. The doctor view's shared passcode is explicitly
**not** real per-user login — see that section for what real auth would need.)

## Team split / build plan

See the original PRD (shared separately) for the Friday–Monday timeline,
team split, and the open questions to close by Sunday (a real daily OPD
count, a doctor on camera, Round 2 judging criteria, the 29/30 Nov deadline
question). This README covers what Claude Code built from that spec; it
doesn't restate the pitch, the demo script, or the deck guidance.
