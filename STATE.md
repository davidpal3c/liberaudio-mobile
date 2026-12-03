# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 3 Dec 2026

## Goal

`SR-08` — `liber-lib` import and local index, behind Settings. (`SR-06` closed 3 Dec 2026.)

## In flight

_none_ — SR-06 reviewed: two review fixes landed, two regression tests added.

## Next

1. `SR-08` — `liber-lib` import and local index
2. `SR-09` — review, write and recap UI

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core`: `npm --prefix core test` → **97/97, exit 0**; `typecheck` → **0**; `screenshot-rescue` `npm test` → **0**,
  3 Dec 2026.
- File ledger probed 2 Dec 2026: WAL, reopen keeps row+alias, unknown `user_version` refused, failed
  migration leaves 0.
- `liber-lib`: **55/55**, 1 Dec 2026 (unchanged).

## Notes

- SR-02 — DDL once in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic, tests use built-in `node:sqlite` (no flag, no dependency), app passes expo-sqlite's
  sync handle. `core/src/sqlite.ts` sits outside the barrel.
- SR-03 — drift sets `state` (D14); reconcile's clock comes from `writeTimesFor`/`lastWriteAt` (SR-06 wires both).
- SR-04 — vetoes always on (D11); `saveMatchEvidence` persists the ladder on every row, SR-09 renders it.
  Edges: `Pt` folds globally (D15); scoring is hand-rolled.
- SR-05 — attempts/charges are rows (D16); `written_at` re-stamps per attempt, a confirm never moves it.
- SR-06 — ambiguity is a state (D17); recap buckets per D18. Not verified: expo-sqlite, real MusicKit,
  and recovery inside Apple's propagation window can still duplicate if a relaunch is immediate.
