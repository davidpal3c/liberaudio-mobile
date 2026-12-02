# State

The only mutable file. Rewrite it at the start and end of every session; keep it under 40 lines.
If a fact here stops being true, fix it in the same session — a stale state file is worse than none.

**Updated:** 2 Dec 2026

## Goal

`SR-02` — ledger schema and migrations, `verified_at` included from the first migration.
Promoted when SR-01 closed; `/goal SR-02` picks it up.

## In flight

_none_ — SR-01 closed 2 Dec 2026: reviewed, green, awaiting commit.

## Next

1. `SR-03` — reconcile engine and drift classification
2. `SR-04` — matcher: margin, vetoes, query ladder
3. `SR-05` — rescue queue, attempt UUIDs, quota idempotency

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a test device with an active subscription, and the MusicKit
  `.aar` files. Runs in parallel; must not wait for SR-01..06.

## Verified

- `screenshot-rescue/core`: `npm test` → **23/23, exit 0**; `npm run typecheck` → **exit 0**, 2 Dec 2026.
- The purity guard was sabotaged in a temp copy (`import "react-native"`) and failed as intended.
- `liber-lib`: `npm test` → **55/55, exit 0**, 1 Dec 2026 (unchanged since the rename).

## Notes

- 2 Dec 2026 — SR-01 identity layer: `contentKey(artist|title)`, strict ISRC, one `recordingKey`
  implementing the `ifnull` rule, alias index over an injected store. SR-02 puts SQLite behind
  `AliasStore`.
- 2 Dec 2026 — Deliberately deferred in normalisation, revisit in SR-04: multi-artist comma credits
  (`"Daft Punk, Pharrell"`) and `Pt.`/`Part` abbreviations.
- 2 Dec 2026 — Two projects, no shared code; only sanctioned link is the read-only `library.json`
  import (D9). `liber-lib/` stays untracked (D12).
