# State

The only mutable file. Rewrite it at the start and end of every session; keep it under 40 lines.
If a fact here stops being true, fix it in the same session — a stale state file is worse than none.

**Updated:** 1 Dec 2026

## Goal

`SR-01` — core skeleton: normalisation and identity.
Set by the orchestrator as the next actionable item; replace with `/goal <ID>`.

## In flight

_none_

## Next

1. `SR-02` — ledger schema and migrations
2. `SR-03` — reconcile engine and drift classification
3. `SR-04` — matcher: margin, vetoes, query ladder

## Blocked

- `LL-01` — owner's Spotify Client ID, then `npm run auth` and one real pull.
- `SR-07` — Apple Developer account, a test device with an active subscription, and the MusicKit
  `.aar` files. Can run in parallel with SR-01..06 and should not wait for them.

## Verified

- `liber-lib`: `npm test` → **55/55 checks, exit 0**, 1 Dec 2026 (after the rename).
- `screenshot-rescue`: nothing to run yet; no code.

## Notes

- 1 Dec 2026 — Two projects, one workspace, no shared code. Only sanctioned link: a read-only
  `library.json` import (D9).
- 1 Dec 2026 — `library-liberator` renamed to `liber-lib`; env prefix unchanged (D12).
- 1 Dec 2026 — The failure-mode review and stack decision are in
  `screenshot-rescue/DESIGN_REVIEW_v2.md`; its §5 is the canonical test list for SR-02..SR-06.
