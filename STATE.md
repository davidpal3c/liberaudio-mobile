# State

Only mutable file; rewrite at the start and end of each session, ≤40 lines. **Updated:** 5 Dec 2026

## Goal

`SR-07` — native spike: OCR on both OSes, one real MusicKit call on each. Android OCR half is run.

## In flight

Nothing. `SR-07` stays `blocked` for its iOS and MusicKit halves, so D10 is still open.

## Next

1. `SR-07`'s MusicKit halves and iOS OCR — paid Apple account, a subscribed device, Xcode 26.4+.
2. `SR-10` without a device: wire OCR → `extractCandidate` → `planSession` into the Scan screen; grow
   `fixtures/shazam/` with more families (a profile + `<file>.mlkit.json` each).
3. `LL-01` the moment the owner supplies a Spotify Client ID.

## Blocked

- `LL-01` — owner's Spotify Client ID (`doctor`: client id missing, no tokens), then `npm run auth`.
- `SR-07` iOS — Xcode 16.0 here and no simulator runtimes; needs 26.4+ or EAS.
- `SR-07` MusicKit — a media identifier + key need a paid account; a user token needs a subscribed device.

## Verified

- `core` `npm test` → **132/132, exit 0**; `core` typecheck → **0**; `app` `tsc --noEmit` → **0**.
- ML Kit in a dev build on `android-35`, 5 Dec 2026: **5/5** reference screenshots resolve to the right
  title and artist through `extractCandidate` (`shazam-v1`), cold start.
- `app` in Expo Go on `android-35`, 5 Dec 2026 (SR-09, unchanged): recap balances at 5 = 2 + 2 + 0 + 1.

## Notes

- `app` is a **development-build** app now: prebuild rewrote `npm run android` to `expo run:android`,
  `android/` is generated and gitignored, and Expo Go can no longer run it — D20 amended, not overturned.
- OCR dependency: `@infinitered/react-native-mlkit-text-recognition` 5.0.1, bundled model, no Play Services.
- Tuning a family is a `LayoutProfile` + a golden `<file>.mlkit.json`; the parser is never edited for one.
- Recognisers disagree on y: ML Kit from the top, `OcrLine.top` from the bottom — convert once, in
  `app/src/ocr.ts`. `cases.json` records ML Kit reading "Is" as "ls": layout right, text wrong.
