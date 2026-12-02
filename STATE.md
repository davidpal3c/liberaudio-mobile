# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 2 Dec 2026

## Goal

`SR-06` — mock Apple Music adapter and mock end-to-end (review → write → recap).

## In flight

_none_ — SR-05 closed 2 Dec 2026: reviewed, one duplicate hole fixed, green.

## Next

1. `SR-06` — mock adapter and mock end-to-end
2. `SR-08` — `liber-lib` import and local index

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core`: `npm --prefix core test` → **82/82**; `typecheck` → **0**; `screenshot-rescue` `npm test` → **0**,
  2 Dec 2026.
- File ledger probed 2 Dec 2026: WAL, reopen keeps row+alias, unknown `user_version` refused, failed
  migration leaves 0.
- `liber-lib`: **55/55**, 1 Dec 2026 (unchanged).

## Notes

- SR-02 — DDL once in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic, tests use built-in `node:sqlite` (no flag, no dependency), app passes expo-sqlite's
  sync handle. `core/src/sqlite.ts` sits outside the barrel.
- SR-03 — drift sets `state` (D14). Reconcile's write clock is caller-supplied: SR-05 persists
  `written_at` and exposes `writeTimesFor`/`lastWriteAt`; **SR-06 must pass them**.
- SR-04 — vetoes always on (D11); a review is sticky through the ladder unless a later shape wins by
  the full margin. SR-05's `saveMatchEvidence` persists it: **SR-06 calls it**, SR-09 renders it.
  Edges: `Pt` folds globally (D15); scoring is hand-rolled.
- SR-05 — attempts/charges are rows (D16); `written_at` re-stamps per attempt, a confirm never moves it. `transient` retries across passes, not within one: `runQueue` leaves the row `approved`.
