# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 5 Dec 2026

## Goal

`SR-10` — acquisition: iOS resumable indexer, Android picker flow. (`SR-09` closed 5 Dec 2026.)

## In flight

Nothing. `5c94300` pushed to `main`; working tree clean.

## Next

1. `SR-07`'s **Android** half — ML Kit in a dev build on `android-35`; no Apple account needed.
2. The OCR parser can be built and tested in `core` first, from block fixtures; no native build needed.
3. `LL-01` the moment the owner supplies a Spotify Client ID.

## Blocked

- `LL-01` — owner's Spotify Client ID (`doctor`: client id missing, no tokens), then `npm run auth`.
- `SR-07` — a media identifier + private key need a paid Apple Developer account, and a user token
  needs a device with an active subscription. `SR-10`/`SR-12` stay gated on it (D10).
- `SR-10`'s iOS indexer — no usable Xcode here (16.0, no simulator runtimes); not an account problem.

## Verified

- `core` `npm test` → **119/119, exit 0**; `core` typecheck → **0**; `app` `tsc --noEmit` → **0**.
- `app` in Expo Go on `android-35`, 5 Dec 2026: batch → choose → write → recap, 5 = 2 written + 2
  skipped + 1 unresolved, balances ✓; import reported "indexed 24 tracks, snapshot of 1 Dec 2026";
  `already_owned` skip shown and undone; force-stop and relaunch kept snapshot + recap (D21).

## Notes

- **Spec §6.3's parser heuristic ("the two largest text blocks") is wrong**, measured on 5 real Shazam
  screenshots (`.cloud-attachments/*.jpg`, 739×1600 downscaled copies): the cover-art wordmark is the
  largest block; the title wraps over 2–3 blocks; "LEVEL BEST" + a tagline sit above it; a "Top Songs"
  row repeats title/artist below; "Play Full Song" OCRs as "J Play Full Song". Anchor on the hero
  region, merge wrapped lines, emit one candidate per screenshot.
- Those screenshots are evidence, not fixtures; iOS Shazam, Vision's `confidence` has no ML Kit peer.
