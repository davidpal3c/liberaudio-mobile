# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 3 Dec 2026

## Goal

`SR-09` — app shell, Settings import, review/write/recap UI. (`SR-13` closed 3 Dec 2026.)

## In flight

`SR-09` — shell scaffolded in `screenshot-rescue/app` (sample batch → review → write → recap, Settings
import); `tsc` and `expo export` green. **Not run in Expo Go**: no AVD booted, so layout and the
DocumentPicker/File read are untested at runtime.

## Next

1. Boot the `android-35` AVD, `npx expo start --android` in Expo Go, walk sample batch → choose →
   write → recap, and import a real `library.json` through the picker.
2. Fix whatever that run exposes, then close `SR-09` in `ROADMAP.md`.

## Blocked

- `LL-01` — owner's Spotify Client ID (`doctor`: client id missing, no tokens), then `npm run auth`.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core` `npm test` → **119/119, exit 0**; `core` typecheck → **0**; `app` `tsc --noEmit` → **0**;
  `app` `expo export -p android` → **exit 0, 1202 modules**; `liber-lib` → **55/55**, 3 Dec 2026.

## Notes

- SR-02 — DDL once in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic: tests use `node:sqlite`, the app passes expo-sqlite's sync handle.
- SR-03/SR-05 — drift sets `state` (D14); attempts/charges are rows (D16), `written_at` re-stamps per attempt.
- SR-04 — vetoes always on (D11); `saveMatchEvidence` persists the ladder, SR-09 renders it.
  Edges: `Pt` folds globally (D15); scoring is hand-rolled.
- SR-06 — ambiguity is a state (D17); recap buckets per D18. Not verified: expo-sqlite, real MusicKit,
  and recovery inside Apple's propagation window can still duplicate if a relaunch is immediate.
- SR-08 — import is pure text→index; a bad track fails the whole file; only `{id,name}` artists accepted.
- SR-13 — skips and review choices are rows (D19); recap is the scope's ledger, cumulative (D21);
  a retry consults the owned index before searching. Decisions write via `resumeSession`, not the plan.
- SR-09 — Expo SDK 58 in Expo Go on Android (D20); no OCR, the Scan screen runs the core's mock.
  SR-10/SR-12 wait on D10.
