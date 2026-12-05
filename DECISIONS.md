# Decisions

Append-only. An `accepted` entry is immutable: to change course, add a new entry with
`supersedes: Dn` — never edit the old one. A `proposed` entry is in force as its stated default, so
work never waits for ratification.

Workflow rules are **not** decisions; they live in `AGENTS.md`.

Each entry: what was decided, why in one line, and what it forbids. Six lines maximum.

---

## D1 — Deezer is not a v1 auto-add target
**Status:** accepted · **1 Dec 2026** · **supersedes:** the spec's §1.2/§5.2 claim that Deezer is
open and self-serve.
New app registration is closed and API access is selective. Build Apple Music first, keep any Deezer
adapter behind credentials, and submit an access request when it is worth an hour.
**Forbids:** promising "Apple Music and Deezer" in copy, store listings or onboarding; scheduling
Deezer on the critical path.

## D2 — One accumulating playlist per provider
**Status:** accepted · **1 Dec 2026**
"LiberAudio" per provider, not one per scan. Simplest ledger, strongest idempotency, and it makes
"1 playlist per provider" mean something.
**Forbids:** per-scan playlists in v1 (they are a v1.1 option, not a default).

## D3 — Quota is counted per rescued track
**Status:** accepted · **1 Dec 2026**
One song written to two providers is one add, matching the user's mental model and the "12 more
ready" copy.
**Forbids:** per-write metering.

## D4 — Launch price is time-boxed, not user-capped
**Status:** accepted · **1 Dec 2026**
$39.99 for the first 60 days, then $59.99. Enforcing "first 500 users" needs state the backend
deliberately does not have.
**Forbids:** any user-counter copy without a KV-backed counter.

## D5 — Storage is `expo-sqlite` plus `expo-secure-store`
**Status:** accepted · **1 Dec 2026**
Reconcile and dedupe are joins. MMKV is a KV store and would force a hand-rolled index.
**Forbids:** MMKV for the ledger; tokens anywhere but Keychain/Keystore.

## D6 — Analytics is Sentry plus RevenueCat only, in v1
**Status:** accepted · **1 Dec 2026**
Crash visibility and the purchase funnel; nothing else has a question attached yet.
**Forbids:** shipping a product-analytics SDK "just in case", or keeping §12 of the spec as a
requirement nobody owns.

## D7 — The review screen auto-skips only when nothing is ambiguous
**Status:** accepted · **1 Dec 2026**
Every match ≥ 0.85 **and** no unresolved item → one-tap write. Otherwise the screen is shown.
**Forbids:** silently writing anything below the confidence floor.

## D8 — Ship 15 free adds, test 25 in beta
**Status:** proposed · **1 Dec 2026**
15 converts a real backlog straight into a wall; 25–30 lets one backlog clear, which is what produces
word of mouth. Ship 15, instrument, decide from data.
**Forbids:** changing the number without the beta numbers in hand.

## D9 — The `liber-lib` import ships in v1, behind Settings
**Status:** proposed · **1 Dec 2026**
It is the only duplicate-prevention that survives a reinstall, and it needs no backend, no new
dependency and no change to `liber-lib`.
**Forbids:** making it required for the matcher; reading a snapshot from a shared location; writing
back to it.

## D10 — iOS-first Apple Music is an acceptable outcome
**Status:** proposed · **1 Dec 2026** · **revisit:** SR-07 result
If Android MusicKit is a multi-week bridge, ship iOS Apple Music, give Android the manual path, and
revisit when the bridge is proven.
**Forbids:** letting a blocked bridge block the ledger or the release.

## D11 — Karaoke/cover/live vetoes are always on
**Status:** proposed · **1 Dec 2026**
Silently adding a cover instead of the real recording is the most damaging single mistake the app can
make.
**Forbids:** auto-adding a candidate whose title/album carries a disqualifying marker absent from the
OCR; the review screen may still offer it with "show anyway".

## D12 — The second project is named `liber-lib`
**Status:** accepted · **1 Dec 2026**
Folder, package name and docs use `liber-lib`. Environment variables keep the `LIBERATOR_` prefix so
existing `.env` files and scripts keep working.
**Forbids:** renaming the folder or the env prefix without a superseding entry.

## D13 — Spotify stays manual inside screenshot-rescue
**Status:** accepted · **1 Dec 2026**
Development Mode is 5 users and Extended Quota is organisations-only. The app never authenticates
against Spotify.
**Forbids:** building a Spotify OAuth flow, or designing UI that assumes one exists.

---

## D14 — A user removal is a `state` value, not a column
**Status:** accepted · **2 Dec 2026**
Drift must be terminal without a new row or column, so reconcile writes the existing `state` column to
`removed_by_user`, and a later re-add by the user confirms that same row rather than writing a second.
**Forbids:** a `removed`/`deleted_at` column or a tombstone row for a user removal; re-offering a
`removed_by_user` row in a write batch.

---

## D15 — A title's `Pt` folds to `part`; a comma credit keeps its full artist
**Status:** accepted · **2 Dec 2026**
`normaliseTitle` folds `Pt`/`Pt.` to `part`, so "Song, Pt. 2" and "Song (Part 2)" are one row;
`primaryArtist` offers only the first credit, and only to the search ladder.
**Forbids:** narrowing the artist inside `contentKey` (two collaborations stay two rows); letting the
matcher treat a variant `part` as an edition qualifier to be stripped.

---

## D16 — Attempts and charges are rows; a refund is a timestamp, and an unidentifiable window blocks
**Status:** accepted · **2 Dec 2026**
`rescue_attempt` records every provider call as `in_flight` before the call and `confirmed`/`failed`
after it; `quota_ledger` charges a confirmed attempt once, keyed by `attempt_id`, holds at most one
live charge per rescue, and refunds by setting `refunded_at` rather than deleting the row. A crash
window with neither a provider id nor an ISRC is `blocked` with a reason, because it cannot be proved
present and the retry could be a duplicate.
**Forbids:** deleting a charge to refund it, charging on anything but a confirmed write, adding a
sixth error kind for "unknown", or auto-retrying an attempt the app cannot identify.

---

## D17 — Ambiguity is a row state, and a relaunch writes only what was approved
**Status:** accepted · **3 Dec 2026**
A coin-flip match is never auto-written and never `rejected` (that means the user said no): a fresh
pass keeps it out of the ledger, an existing row is parked `needs_review`, and a rescan revives it so
the pair is shown again. `writableRowIds` returns `approved|writing` only — `proposed` is a match
nobody approved, and a relaunch must not turn the review screen into an auto-add.
**Forbids:** writing a `needs_review` row, letting `resumeSession` write `proposed`, or reusing
`rejected` for "needs your call".

---

## D18 — Recap buckets: a provider refusal is blocked; ownership matches ISRC *or* spelling
**Status:** accepted · **3 Dec 2026**
`unavailable`/`failed` counts as `blocked`, not `unresolved`: the match was right and the user has
nothing to re-pick. The owned index answers `has()` on the ISRC **or** the content key, because OCR
rarely yields an ISRC and an import that only helps perfect scans is not worth importing.
**Forbids:** a fifth recap bucket (the invariant stays `written + skipped + blocked + unresolved =
candidates`), and an owned index keyed on ISRC alone.

---

## D19 — Skips are durable; a review choice is a stored row
**Status:** accepted · **3 Dec 2026**
`scan_skip` records every scan refusal so a recap after a relaunch still lists it and balances;
`decideReview` persists the chosen top, runner-up, or vetoed "show anyway" (D11) as an approved row.
Undo lifts a rejection tombstone, re-plans an `already_owned`/`duplicate` candidate, and approves a
`needs_review` pair; `already_handled` is a playlist fact with no re-add in v1.
**Forbids:** a recap that knows only this pass's skips; re-adding an `already_handled` track.

---

## D20 — The app is Expo SDK 58, verified in Expo Go on Android
**Status:** accepted · **3 Dec 2026**
`app/` is Expo SDK 58 + TypeScript strict + Expo Router; approved deps are Router's peers,
`expo-sqlite`, `expo-document-picker`, `expo-file-system`, with `jest-expo` and
`@testing-library/react-native` in dev. Name LiberAudio, slug `liberaudio`, bundle `com.liberaudio.app`.
SR-09 is verified in Expo Go on an Android emulator; iOS waits for Xcode 26.4+ or EAS (SR-07).
**Forbids:** Zustand/Sentry/RevenueCat before their row; calling Expo Go an iOS or native-module check.

---

## D21 — The recap is the scope's ledger, and the owned index answers a retry
**Status:** accepted · **3 Dec 2026**
`recapScope` counts every row in the scope plus every refusal still standing, so a relaunch and a
fresh run report the same numbers; a scan's own result is the plan it produced, not the recap. A
candidate that reaches the catalogue search consults the owned index first, so an unresolved retry
becomes `already_owned` and its row stays retryable if the snapshot goes away.
**Forbids:** a recap that mixes scope rows with one scan's skips; searching a candidate the imported
snapshot already owns; deleting the row a skip accounts for.

---

## Spike results

Appended by SR-07, newest last. Each entry: platform, what was tried, pass/fail, and which fallback
D10 selects.

### 5 Dec 2026 — Android: OCR **pass**; MusicKit **not run**

**Tried:** an Expo SDK 58 development build (`expo prebuild -p android`, `assembleDebug` for x86_64) with
`@infinitered/react-native-mlkit-text-recognition` 5.0.1 and its `react-native-mlkit-core` peer, using
the bundled `com.google.mlkit:text-recognition:16.0.1` model, installed on the `android-35` emulator and
run over `fixtures/shazam/*.jpg` through core's layout pass (`core/src/layout.ts`, profile `shazam-v1`).
**Result:** **5/5 pass** — every page resolves to the right title and artist (739×1600, 9–15 lines per
page). ML Kit needs no account, no subscription and no Play Services for OCR; the development build
builds and runs. That dependency is now the app's OCR dependency, and the only new one.
**Two traps:** ML Kit measures y from the image's *top* while `OcrLine.top` grows upwards from the
bottom, so a missing flip reads as `no_artist` with perfectly correct text; and its boxes indent a title
by up to 0.04 against the artist line, so title lines align to each other, never to the artist.
**Still unrun:** iOS OCR (needs Xcode 26.4+; this machine has 16.0 and no simulator runtimes) and both
real MusicKit calls (a media identifier and key need a paid Apple Developer account, and a Music User
Token needs a device with an active subscription). D10 stays open until those run.
