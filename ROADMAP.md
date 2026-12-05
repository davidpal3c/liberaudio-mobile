# Roadmap

One row per work item. Order is the order: take the first `todo` unless a row says it runs in
parallel. Acceptance lives in the row — if it is not testable, it is not a row.

Status: `todo` · `doing` · `blocked` · `done` · `later`. IDs are permanent; never renumber, never reuse.

Derived from `screenshot-rescue/DESIGN_REVIEW_v2.md` §3/§5 (failure fixes and the adversarial suite)
and `liber-lib/SPEC.md` §7 (roadmap). Where a row and a spec disagree, the row wins until a decision
says otherwise.

## screenshot-rescue

Sequencing: **no UI before SR-06 and SR-13.** SR-07 runs in parallel from week one — it is the only row
that can invalidate the plan, so it must fail early rather than late.

| ID | Item | Source | Done when | Status |
|---|---|---|---|---|
| SR-00 | Workspace and contracts settled | review §8, `AGENTS.md` | workflow files exist, spec carries the corrections banner, no code is claimed that does not exist | done |
| SR-01 | Core skeleton: normalisation and identity (`contentKey`, ISRC, alias resolution) | review §2 R1/R4, §4 | `node --test` in the core package is green; a test asserts no `react-native` import is reachable from core | done |
| SR-02 | Ledger schema and migrations: `rescue`, `rescue_alias`, `scan_asset`, `tombstone` | review §4 | fresh DB migrates from empty; a row round-trips all state fields; an unknown `schemaVersion` is refused with a readable message | done |
| SR-03 | Reconcile engine and drift classification (`verified_at`, `removed_by_user`) | review §2 R3 | tests: present → confirmed, absent-after-confirm → user removed, absent-never-verified → retry; a user-removed track is never re-added silently | done |
| SR-04 | Matcher: margin, disqualifier vetoes, four-shape query ladder | review §2 R5/R6, §5 (tests 5–8) | karaoke trap, four-title variant and ladder fixtures pass; ambiguous pairs route to review, never auto-write | done |
| SR-05 | Rescue queue, attempt UUIDs, quota idempotency | review §2 R8/R10 | crash-retry test writes no duplicate; a refunded write is not charged twice against quota | done |
| SR-06 | Mock Apple Music adapter and mock end-to-end (review → write → recap) | review §5, spec §6.2 | all 12 checks in `DESIGN_REVIEW_v2.md` §5 pass against mocks, including kill/resume at three points | done |
| SR-07 | **Native spike** (parallel): OCR on both OSes; one real MusicKit call on iOS and one on Android | review §7 | a dated `Spike results` entry in `DECISIONS.md` records pass/fail per platform, and D10 is confirmed or overturned | blocked — Android OCR **passed 5 Dec 2026** (Spike results); iOS OCR and both MusicKit calls need a paid Apple account, a subscribed device and Xcode 26.4+ |
| SR-08 | `liber-lib` import and local index, behind Settings | review §6 | importing the fixture `library.json` tags owned/not-owned and reports the count; an unknown `schemaVersion` is refused; the app works unchanged with no import | done |
| SR-13 | Durable skips and review decisions in core: `scan_skip`, `recordSkips`/`listSkips`/`recapScope`, `decideReview`, `undoSkip`, and a `mock` subpath export for the app | review §1, §4, §5.2; D19 | a recap read after a relaunch lists every skip and balances; a runner-up and a vetoed "show anyway" both persist a writable row; every undo path is tested; `npm --prefix core test` and `npm --prefix core run typecheck` pass from `screenshot-rescue/` | done |
| SR-09 | App shell, Settings import and review/write/recap UI (every skip visible, with reason and undo) | spec §6.2, review §1, §6; D20 | the app runs in Expo Go; Settings imports `library.json` and reports "indexed N tracks, snapshot of date"; recap reconciles `written + skipped + blocked + unresolved = candidates`; every skipped row is inspectable and reversible | done |
| SR-10 | Acquisition: iOS resumable indexer, Android picker flow | spec §4, review §7 | iOS index resumes across a kill with per-asset checkpoints; Android multi-session flow shows a running count; **cannot close while SR-07 is unrun** — the Android half only exists if SR-07 confirms Android MusicKit (D10) | todo |
| SR-11 | Billing and paywall at all triggers | spec §7 | three SKUs; quota enforced from entitlement; restore purchases works | todo |
| SR-12 | Beta and store submission | spec §10 | TestFlight and Play internal track live; review notes cover the photo-permission rationale; **cannot close while SR-07 is unrun** — store copy and platform claims depend on the D10 outcome | todo |

## liber-lib

| ID | Item | Source | Done when | Status |
|---|---|---|---|---|
| LL-01 | Real-account validation run | `liber-lib/SPEC.md` §7 (v0.2) | a real snapshot exists; its counts reconcile with the Spotify client; `/items` response shape, ISRC coverage and pull duration are recorded in `STATE.md` § Verified | blocked — needs the owner's Spotify Client ID and one `npm run auth` |
| LL-02 | Freeze the producer contract for screenshot-rescue | review §6, `liber-lib/SPEC.md` §4 | `SPEC.md` documents the fields the consumer needs (`schemaVersion`, `tracks[].isrc|title|artists|album|durationMs`, `likes[].addedAt`, `playlists[].items[]`); any change is additive and version-bumped | todo |
| LL-03 | Second-source decision (Apple Music, Last.fm, or none) | `liber-lib/SPEC.md` §7 (v0.3) | a `DECISIONS.md` entry is `accepted`; no adapter code starts before it | todo |
| LL-04 | Local browsing UI | `liber-lib/SPEC.md` §7 (v1.0) | not scheduled until LL-01 passes | later |

## Not on the roadmap, on purpose

- Deezer as a v1 auto-add target — blocked externally (D1). An adapter shell may exist behind
  credentials; no marketing copy may promise it.
- A live Spotify API integration in screenshot-rescue (D13).
- Anything that touches audio, in either project. That is a boundary, not a backlog item.
- Convergence of the two codebases. The only sanctioned link is a read-only `library.json` import (D9).
