# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 2 Dec 2026

## Goal

`SR-05` — rescue queue, attempt UUIDs, quota idempotency.

## In flight

_none_ — SR-04 closed 2 Dec 2026: reviewed, green, committed.

## Next

1. `SR-05` — rescue queue, attempt UUIDs, quota idempotency
2. `SR-06` — mock adapter and mock end-to-end
3. `SR-08` — `liber-lib` import and local index

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core`: `npm --prefix core test` → **70/70**; `typecheck` → **0**; root `npm test` → **0**, all 2 Dec 2026.
- File ledger probed 2 Dec 2026: WAL, reopen keeps row+alias, unknown `user_version` refused, failed
  migration leaves 0.
- `liber-lib`: **55/55**, 1 Dec 2026 (unchanged).

## Notes

- SR-02 — DDL once in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic, tests use built-in `node:sqlite` (no flag, no dependency), app passes expo-sqlite's
  sync handle. `core/src/sqlite.ts` sits outside the barrel.
- SR-03 — drift sets `state` (D14). Reconcile's write clock is caller-supplied (`writeTimes`,
  `lastWriteAt`): **SR-05 must persist a write timestamp and pass it**.
- SR-04 — vetoes always on (D11); a review is sticky through the ladder unless a later shape wins by
  the full margin. `resolve` returns every attempt and every vetoed candidate: **SR-05 persists
  attempts, SR-09 renders them.** Edges: `Pt` folds globally (D15); scoring is hand-rolled.
