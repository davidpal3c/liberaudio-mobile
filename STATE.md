# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 3 Dec 2026

## Goal

`SR-09` — review, write and recap UI. (`SR-08` closed 3 Dec 2026; `SR-06` before it.)

## In flight

_none_ — SR-08 reviewed: real importer, fixture matched to the producer's shape.

## Next

1. `SR-09` — review, write and recap UI

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core` `npm test` → **106/106, exit 0**; `typecheck` → **0**; `screenshot-rescue` `npm test` → **0**, 3 Dec 2026.
- File ledger probed 2 Dec 2026: WAL, reopen keeps row+alias, unknown `user_version` refused, failed
  migration leaves 0.
- `liber-lib`: **55/55**, 1 Dec 2026 (unchanged).

## Notes

- SR-02 — DDL once in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic: tests use built-in `node:sqlite`, the app passes expo-sqlite's sync handle.
- SR-03 — drift sets `state` (D14); reconcile's clock comes from `writeTimesFor`/`lastWriteAt` (SR-06 wires both).
- SR-04 — vetoes always on (D11); `saveMatchEvidence` persists the ladder on every row, SR-09 renders it.
  Edges: `Pt` folds globally (D15); scoring is hand-rolled.
- SR-05 — attempts/charges are rows (D16); `written_at` re-stamps per attempt, a confirm never moves it.
- SR-06 — ambiguity is a state (D17); recap buckets per D18. Not verified: expo-sqlite, real MusicKit,
  and recovery inside Apple's propagation window can still duplicate if a relaunch is immediate.
- SR-08 — import is pure text→index; a bad track fails the whole file; only `{id,name}` artists accepted.
- SR-09/SR-10 sit on D10's **proposed** iOS-first default until SR-07 runs; Android MusicKit is unproven.
