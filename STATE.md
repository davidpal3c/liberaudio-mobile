# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 2 Dec 2026

## Goal

`SR-04` — matcher: margin, disqualifier vetoes, four-shape query ladder.

## In flight

_none_ — SR-03 closed 2 Dec 2026: reviewed, green, committed.

## Next

1. `SR-04` — matcher: margin, vetoes, query ladder
2. `SR-05` — rescue queue, attempt UUIDs, quota idempotency
3. `SR-06` — mock adapter and mock end-to-end

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core`: `npm --prefix core test` → **47/47**; `typecheck` → **0**, both 2 Dec 2026. Purity guard
  verified by sabotage in SR-01.
- File ledger probed 2 Dec 2026: WAL, reopen keeps row+alias, unknown `user_version` refused, failed
  migration leaves 0.
- `liber-lib`: **55/55**, 1 Dec 2026 (unchanged).

## Notes

- SR-02 — DDL once in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic, tests use built-in `node:sqlite` (no flag, no dependency), app passes expo-sqlite's
  sync handle. `core/src/sqlite.ts` sits outside the barrel.
- SR-03 — drift sets `state` (D14). Reconcile's write clock is caller-supplied (`writeTimes`,
  `lastWriteAt`) because no write path exists: **SR-05 must persist a write timestamp and pass it**.
- SR-04 deferred — multi-artist comma credits, `Pt.`/`Part`; only shared artefact with liber-lib is
  the read-only `library.json` import (D9).
