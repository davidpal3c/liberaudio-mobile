# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 2 Dec 2026

## Goal

`SR-03` — reconcile engine and drift classification (`verified_at`, `removed_by_user`).

## In flight

_none_ — SR-02 closed 2 Dec 2026: reviewed, green, committed.

## Next

1. `SR-04` — matcher: margin, vetoes, query ladder
2. `SR-05` — rescue queue, attempt UUIDs, quota idempotency
3. `SR-06` — mock adapter and mock end-to-end

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s. Parallel.

## Verified

- `core`: `npm --prefix core test` → **35/35, exit 0**; `typecheck` → **exit 0**, 2 Dec 2026; purity
  guard failed as intended when sabotaged with `import "react-native"`.
- File-backed ledger probed 2 Dec 2026 (outside the suite): WAL, reopen keeps row and alias, unknown
  `user_version` refused readably, a failed migration leaves 0.
- `liber-lib`: `npm test` → **55/55, exit 0**, 1 Dec 2026 (unchanged since the rename).

## Notes

- 2 Dec 2026 — SR-02: DDL lives once in `core/src/schema.ts`, versioned by `pragma user_version`;
  `LedgerDatabase` is driver-agnostic, tests use built-in `node:sqlite` (no flag on Node 22.21.1, no
  dependency), the app passes expo-sqlite's sync handle. `core/src/sqlite.ts` is outside the barrel.
- 2 Dec 2026 — `recordingIdentity` needs a usable text key even with a valid ISRC (`content_key` is
  `not null`), so blank artist/title throws `InvalidIdentityInputError` (pinned in a test).
- 2 Dec 2026 — Deferred normalisation (SR-04): multi-artist comma credits, `Pt.`/`Part`; no shared
  code with liber-lib, only the read-only `library.json` import (D9).
