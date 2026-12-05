# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 5 Dec 2026

## Goal

`SR-10` — acquisition: iOS resumable indexer, Android picker flow. (`SR-09` closed 5 Dec 2026.)

## In flight

Nothing. `SR-10`'s Android half waits on `SR-07` (D10); the iOS indexer is the half that can start.

## Next

1. `SR-07` first if the owner has the account and device; otherwise start `SR-10`'s iOS indexer.
2. `LL-01` the moment the owner supplies a Spotify Client ID.

## Blocked

- `LL-01` — owner's Spotify Client ID (`doctor`: client id missing, no tokens), then `npm run auth`.
- `SR-07` — Apple Developer account, a device with an active subscription, MusicKit `.aar`s.

## Verified

- `core` `npm test` → **119/119, exit 0**; `core` typecheck → **0**; `app` `tsc --noEmit` → **0**.
- `app` in Expo Go on `android-35`, 5 Dec 2026: batch → choose → write → recap, 5 = 2 written + 2
  skipped + 1 unresolved, balances ✓; import reported "indexed 24 tracks, snapshot of 1 Dec 2026";
  `already_owned` skip shown and undone; force-stop and relaunch kept snapshot + recap (D21).

## Notes

- SR-02 — DDL in `core/src/schema.ts`, versioned by `pragma user_version`; `LedgerDatabase` is
  driver-agnostic (tests `node:sqlite`, app expo-sqlite).
- SR-03/SR-05 — drift sets `state` (D14); attempts/charges are rows (D16), `written_at` re-stamps.
- SR-04 — vetoes always on (D11); `saveMatchEvidence` persists the ladder. `Pt` folds globally (D15).
- SR-06 — ambiguity is a state (D17); recap buckets per D18. Unverified: real MusicKit, propagation relaunch.
- SR-08 — import is pure text→index; a bad track fails the whole file; only `{id,name}` artists accepted.
- SR-13 — skips and choices are rows (D19); recap is the scope's ledger (D21); a retry checks the owned index first.
- SR-09 — Expo SDK 58 in Expo Go (D20); no OCR, the Scan screen runs core's mock. Import reads the
  picker's `content://` URI (its cache copy is outside the sandbox); an undone skip stays listed. D10 gates SR-10/SR-12.
