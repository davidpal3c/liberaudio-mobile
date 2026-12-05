# screenshot-rescue — builder handoff

You build **one roadmap item** inside this folder. Read this file, then the item, then start. Nothing
here is optional; §4 is the contract and §7 is why a session gets stopped.

## 1. Your scope

- You own one row in `../ROADMAP.md` — the one named in `../STATE.md` § Goal. Not the project, not
  the architecture, not the roadmap.
- You work **only** inside `screenshot-rescue/`.
- You do not edit `../ROADMAP.md`, `../DECISIONS.md`, `../STATE.md` (except your own progress line),
  `../README.md`, `../AGENTS.md`, or anything in `../liber-lib/`.
- You do not commit, stage or push. You report; the orchestrator reviews the change and commits it.
- If the item is blocked, wrong, or turns out to be two items: stop and report. Do not substitute a
  different item and do not invent scope to fill the session.

## 2. Read order

1. `../AGENTS.md` — the protocol you are about to follow.
2. `../STATE.md` — the goal and what was last verified.
3. Your row in `../ROADMAP.md` — the **Done when** is your definition of success.
4. This folder's `DESIGN_REVIEW_v2.md`, **only the sections the row's Source names**.
5. `LiberAudio_Project_Spec_v1.md`, **only for product intent** — it is partly superseded and its
   banner says where. Never implement against a superseded section.

`DESIGN_REVIEW_v2.md` §5 is the canonical test list for the core. Write those tests; they are the
product, not an afterthought.

## 3. What exists

- `LiberAudio_Project_Spec_v1.md` — the original v1 spec, with a status banner. Source of truth for
  *what the product is*; superseded on §5–§7.
- `DESIGN_REVIEW_v2.md` — the failure-mode review, the ledger schema, the adversarial suite, the
  liber-lib contract and the stack verdict. **This is the load-bearing document.**
- `core/` — the pure TypeScript package (SR-01…SR-13): identity, matcher, ledger, queue, session.
  `npm --prefix core test` and `npm --prefix core run typecheck` from `screenshot-rescue/`.
- `app/` — the Expo SDK 58 shell (SR-09, D20): Expo Router screens over `core`, expo-sqlite as the
  driver. No OCR or MusicKit yet; the Scan screen runs the core's mock provider as a sample batch.

## 4. Contracts you must not break

These are the product. A refactor that weakens one is a regression even if the tests still pass.

1. **No silent drop.** Every candidate ends in exactly one visible place: written, surfaced,
   skipped-with-reason, blocked, or unresolved. Nothing leaves the pipeline unaccounted for, and
   every skip is inspectable and reversible in the UI.
2. **Write-once, per `(provider, playlist)`.** "Already handled" is a property of a playlist, not of a
   song. The key is `isrc | provider_track_id`, never OCR text.
3. **A claim is not a fact.** `state = 'written'` with `verified_at = null` is unproven. Anything that
   reads the ledger must check `verified_at`, and reconcile resolves the in-between.
4. **Reconcile is read-only.** It never writes to a provider. Never reconcile in the seconds after a
   write: Apple documents propagation delay, so an immediate read-back produces false drift.
5. **A user deletion is respected.** A track confirmed written and later absent is `removed_by_user`,
   never silently re-added.
6. **Quota is charged on confirmed writes only**, keyed by attempt id. Crashes must not cost the user
   a rescue.
7. **The core is pure TypeScript.** No `react-native`, `expo-*` or UI import may be reachable from the
   core package. One test asserts this.
8. **Errors are typed:** `transient`, `rate_limited`, `auth_expired`, `unavailable`, `not_found`. Only
   the first two retry automatically.

## 5. Boundaries

- **No audio, ever.** No downloading, no DRM work, no streams saved to disk. Metadata and playlists only.
- **No scraping.** Not as a fallback for anything.
- **No live Spotify API** (D13). Spotify is a manual export: deep links and copyable text.
- **No accounts, no server-side user data.** The only backend is a stateless token minter, and only
  when SR-07/SR-11 needs it.
- **Android: system Photo Picker only.** No `READ_MEDIA_IMAGES`. This is a submission-blocking policy
  risk, not a preference.
- **No new dependency** without an entry in `DECISIONS.md`. The app necessarily has a build chain; that
  is not a licence to add libraries.

## 6. Toolchain, so you do not invent one

- TypeScript, strict. Core tests run on `node --test` — no test framework dependency.
- Preferred: `node --experimental-strip-types --test 'core/test/**/*.test.ts'` on Node ≥ 22.6, which
  means **erasable syntax only** in core (string unions, no `enum`, no parameter properties).
  Typecheck with `tsc --noEmit`.
- If that flag proves unreliable on the installed Node (v22.21.1), fall back to `tsc` emitting to
  `dist/` and run `node --test` on the compiled output. Pick one, record the choice in
  `../STATE.md` § Notes, and stop debating it.
- Core lives in `core/` and exports plain functions plus the SQL schema as a string or `.sql` file.
  It must be runnable without a simulator.

## 7. Done, and how to report

**Done** = the row's *Done when* command passes, verbatim, with the output captured. Not "it compiles",
not "the logic looks right".

Report in ≤ 12 lines: the item ID, what changed (files, one clause each), the exact command run and
its exit status, what was **not** verified, and the one thing you would do next. If something failed,
say it failed and show the first useful error line. A clean report of a failure is worth more than a
hopeful report of a success.

## 8. Traps that have already cost time

- **Expo Go cannot run the OCR or MusicKit features** (SR-10+): native modules rule those out
  permanently, and a development build is required. The SR-09 shell has neither, so it *is* verified in
  Expo Go on Android (D20) — never describe that run as a native-module check.
- **In Expo Go the picker's cache copy is unreadable.** `copyToCacheDirectory: true` returns a `file://`
  path under the host app's cache, outside the experience sandbox, and expo-file-system refuses it with
  "Missing 'READ' permission". Import reads the picker's `content://` URI instead (SR-09, 5 Dec 2026).
- **ML Kit returns no per-block confidence score.** `ocrConfidence` must be a parser-derived heuristic,
  or it must be dropped. Do not build UI on a number that does not exist.
- **ML Kit measures y downwards from the image's top; `OcrLine.top` grows upwards from the bottom.**
  The conversion belongs in `app/src/ocr.ts` and nowhere else. Skip it and every page refuses as
  `no_artist` while the text reads perfectly, which looks like a parser bug and is not (5 Dec 2026).
- **From SR-10 a development build is the only way to run the app,** and it needs one ABI: prebuild
  generates `app/android/gradle.properties`, where `reactNativeArchitectures=x86_64` on the emulator
  avoids building four ABIs for nothing. Prebuild also rewrites `npm run android` to `expo run:android`.
  `app/android/` is generated, gitignored, and never edited by hand for a fix.
- **Fixtures go into the app's own sandbox, not `/sdcard`.** The redirect has to run inside `run-as`:
  `cat file | adb shell "run-as com.liberaudio.app sh -c 'cat > files/shazam/name.jpg'"` — without the
  outer quotes the redirect lands outside the sandbox and fails with a bare "No such file".
- **The Android picker cannot be defaulted to an album.** Open the Albums tab and say so in the copy.
  Selection per session is also capped, so design for multiple sessions.
- **Apple's add-tracks endpoint documents no duplicate rejection** and warns of propagation delay.
  Idempotency is the adapter's job, from a membership set, never the provider's.
- **The karaoke trap is the most common wrong match**: right title, wrong recording. Vetoes are always
  on (D11).
- **One absolute similarity threshold is not a decision.** Use the margin between top two.
- **`localhost` and `127.0.0.1` are different strings** to every OAuth provider you will touch later.

## 9. If you are unsure

Make the smallest reasonable choice, write one line about it in `../STATE.md` § Notes, and continue.
Ask only when a §4 contract or a §5 boundary would break — then ask one specific question, with the
options already weighed.
