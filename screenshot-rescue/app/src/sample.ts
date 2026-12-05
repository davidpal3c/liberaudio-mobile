/**
 * The sample batch the shell uses until SR-10 brings OCR in.
 *
 * It is a real batch: the same `planSession` the screenshot path will call, a
 * mock provider (the core's own, the one SR-06 tests), and candidates chosen to
 * exercise every outcome the screens have to render — an accepted match, a
 * duplicate screenshot, a coin-flip pair that needs the user, and a recording
 * the catalogue does not have.
 */

import type { Candidate } from "screenshot-rescue-core";
import type { ScanCandidate } from "screenshot-rescue-core";

/** Tracks the mock provider's catalogue answers with. */
export const SAMPLE_CATALOGUE: readonly Candidate[] = [
  { id: "trk-get-lucky", title: "Get Lucky", artist: "Daft Punk", album: "Random Access Memories" },
  { id: "trk-twin-a", title: "Twin", artist: "The Same", album: "First Pressing" },
  { id: "trk-twin-b", title: "Twin", artist: "The Same", album: "Other Pressing" },
  { id: "trk-nightcall", title: "Nightcall", artist: "Kavinsky", album: "OutRun" },
];

let run = 0;

/** Four screenshots' worth of text, as the parser would hand them over. */
export function sampleCandidates(): ScanCandidate[] {
  run += 1;
  const id = (index: number): string => `sample-${run}-${index}`;
  return [
    { candidateId: id(1), artist: "Daft Punk", title: "Get Lucky" },
    { candidateId: id(2), artist: "Daft Punk", title: "Get Lucky (feat. Pharrell Williams)" },
    { candidateId: id(3), artist: "The Same", title: "Twin" },
    { candidateId: id(4), artist: "Kavinsky", title: "Nightcall" },
    { candidateId: id(5), artist: "Nobody", title: "Nowhere Song" },
  ];
}
