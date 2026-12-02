/**
 * The matcher: is this catalogue candidate the recording in the screenshot?
 * (DESIGN_REVIEW_v2 §2 R5, §5 tests 1 and 5–6.)
 *
 * Three decision variables, never one:
 *   - a hard threshold, so 0.71 against 0.70 is never "accepted";
 *   - a margin between the top two, so a near-tie is reviewable;
 *   - disqualifier vetoes, so "the title is right but this is a karaoke cover"
 *     is eliminated before it can win (D11: vetoes are always on).
 *
 * Every ambiguous pair becomes `review` carrying both candidates. This module
 * is pure: no provider call, no clock, no ledger write. A decision is a value,
 * and `accept` is still only a proposal — SR-05 owns the write.
 */

import { normaliseIsrc } from "./isrc.ts";
import { normaliseArtist, normaliseTitle } from "./normalise.ts";

export interface OcrRecording {
  readonly title: string;
  readonly artist: string;
  /** Only when the screenshot parser produced one. */
  readonly album?: string | null;
  /** Only when the caller has one (a liber-lib import, a previous match). */
  readonly isrc?: string | null;
}

export interface Candidate {
  /** `provider_track_id`. The only stable name a provider gives us. */
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album?: string | null;
  readonly isrc?: string | null;
}

export interface MatchScore {
  /** Per-field, so the review screen can say *why* it is unsure. */
  readonly title: number;
  readonly artist: number;
  /** Evidence for the review screen; deliberately not part of `total`. */
  readonly album: number | null;
  /** `0.6 * title + 0.4 * artist`. */
  readonly total: number;
}

export interface ScoredCandidate {
  readonly candidate: Candidate;
  readonly score: MatchScore;
}

export type VetoReason =
  | "karaoke"
  | "in the style of"
  | "made famous by"
  | "tribute"
  | "instrumental"
  | "8-bit"
  | "lullaby"
  | "cover"
  | "live"
  | "remix";

export interface VetoedCandidate {
  readonly candidate: Candidate;
  readonly score: MatchScore;
  readonly veto: VetoReason;
}

/** At or above this, a candidate is certain enough to propose. */
export const ACCEPT_THRESHOLD = 0.72;
/** A top-two gap below this is a coin flip laundered through a float. */
export const MARGIN = 0.06;
/** Below this, the candidate is not even worth the user's four seconds. */
export const REVIEW_FLOOR = 0.5;
/** Shape 3 searches a title alone, so the artist still has to carry it. */
export const TITLE_ONLY_ARTIST_FLOOR = 0.8;

const TITLE_WEIGHT = 0.6;
const ARTIST_WEIGHT = 1 - TITLE_WEIGHT;

/**
 * Distinctive markers are words no ordinary title carries by accident, so they
 * count anywhere in the candidate's title, artist or album.
 */
const DISTINCTIVE_MARKERS: ReadonlyArray<readonly [VetoReason, RegExp]> = [
  ["karaoke", /\bkaraoke\b/],
  ["in the style of", /\bin the style of\b/],
  ["made famous by", /\bmade famous by\b/],
  ["tribute", /\btribute\b/],
  ["instrumental", /\binstrumental\b/],
  ["8-bit", /\b8[\s-]?bit\b/],
  ["lullaby", /\blullaby\b/],
];

/**
 * Contextual markers are ordinary words — "Live and Let Die" is not a live
 * recording — so they only count inside a bracketed group or a trailing
 * ` - group` on the candidate's title.
 */
const CONTEXTUAL_MARKERS: ReadonlyArray<readonly [VetoReason, RegExp]> = [
  ["cover", /\bcover(?:ed|s)?\b/],
  ["live", /\blive\b/],
  ["remix", /\b(?:re-?mix|rmx|bootleg|mashup)\b/],
];

const BRACKETED_GROUP = /[\(\[]([^\)\]]*)[\)\]]/g;
const TRAILING_DASH_GROUP = /\s[-\u2013\u2014]\s(.+)$/;

function clamp01(value: number): number {
  if (value < 0) return 0;
  return value > 1 ? 1 : value;
}

function words(text: string): string[] {
  return text === "" ? [] : text.split(" ");
}

function tokenOverlap(left: string, right: string): number {
  const a = new Set(words(left));
  const b = new Set(words(right));
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function bigrams(text: string): Map<string, number> {
  const compact = text.replace(/ /g, "");
  const counts = new Map<string, number>();
  for (let index = 0; index < compact.length - 1; index += 1) {
    const gram = compact.slice(index, index + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

/**
 * Character bigrams, penalised by the difference in length. Without the penalty
 * "creep" scores 0.89 against "creepin", which is exactly the prefix-confidence
 * trap R5 is about.
 */
function bigramDice(left: string, right: string): number {
  const a = bigrams(left);
  const b = bigrams(right);
  let aTotal = 0;
  let bTotal = 0;
  let shared = 0;
  for (const count of a.values()) aTotal += count;
  for (const count of b.values()) bTotal += count;
  if (aTotal === 0 || bTotal === 0) return 0;
  for (const [gram, count] of a) shared += Math.min(count, b.get(gram) ?? 0);

  const dice = (2 * shared) / (aTotal + bTotal);
  const longest = Math.max(left.length, right.length);
  const lengthPenalty = longest === 0 ? 0 : 1 - Math.abs(left.length - right.length) / longest;
  return dice * lengthPenalty;
}

/**
 * Similarity of two **already normalised** strings, in [0, 1].
 *
 * Half token overlap, half character bigrams: the first keeps word order and
 * extra words honest ("get lucky" against "get lucky part 2"), the second
 * absorbs a typo inside a single word. Equal strings are exactly 1, so an exact
 * normalised match is never a float accident.
 */
export function textScore(left: string, right: string): number {
  if (left === "" || right === "") return 0;
  if (left === right) return 1;
  return clamp01(0.5 * tokenOverlap(left, right) + 0.5 * bigramDice(left, right));
}

/** The bracketed groups and trailing `- group` of a title, lowercased. */
function qualifierText(title: string): string {
  const groups: string[] = [];
  for (const match of title.matchAll(BRACKETED_GROUP)) {
    const group = match[1];
    if (group !== undefined) groups.push(group);
  }
  const trailing = TRAILING_DASH_GROUP.exec(title);
  const trailingGroup = trailing?.[1];
  if (trailingGroup !== undefined) groups.push(trailingGroup);
  return groups.join(" | ").toLowerCase();
}

/**
 * The veto, or null. Reads the provider's own wording rather than the
 * normalised form: `live` is an edition qualifier that normalisation strips, so
 * the raw string is the only place it is still visible.
 *
 * A marker the OCR text carries too is not a veto — the user asked for that
 * version (D11's carve-out), and the same rule keeps `Live and Let Die` and a
 * band actually named Live out of trouble.
 */
export function disqualifierFor(ocr: OcrRecording, candidate: Candidate): VetoReason | null {
  const ocrText = `${ocr.title} ${ocr.artist} ${ocr.album ?? ""}`.toLowerCase();
  const evidence = `${candidate.title} ${candidate.artist} ${candidate.album ?? ""}`.toLowerCase();
  const qualifiers = qualifierText(candidate.title);

  for (const [reason, pattern] of DISTINCTIVE_MARKERS) {
    if (pattern.test(evidence) && !pattern.test(ocrText)) return reason;
  }
  for (const [reason, pattern] of CONTEXTUAL_MARKERS) {
    if (pattern.test(qualifiers) && !pattern.test(ocrText)) return reason;
  }
  return null;
}

export function scoreCandidate(ocr: OcrRecording, candidate: Candidate): MatchScore {
  const title = textScore(normaliseTitle(ocr.title), normaliseTitle(candidate.title));
  const artist = textScore(normaliseArtist(ocr.artist), normaliseArtist(candidate.artist));
  const album =
    ocr.album === undefined || ocr.album === null || candidate.album === undefined || candidate.album === null
      ? null
      : textScore(normaliseTitle(ocr.album), normaliseTitle(candidate.album));

  return { title, artist, album, total: TITLE_WEIGHT * title + ARTIST_WEIGHT * artist };
}

export interface MatchOptions {
  readonly acceptThreshold?: number;
  readonly margin?: number;
  readonly reviewFloor?: number;
}

export type MatchDecision =
  /** Certain enough to propose. Still a proposal: the caller owns the write. */
  | {
      readonly kind: "accept";
      readonly candidate: Candidate;
      readonly score: MatchScore;
      /** A valid ISRC identified the recording, so the margin did not apply. */
      readonly byIsrc: boolean;
      readonly runnerUp: ScoredCandidate | null;
      readonly eliminated: readonly VetoedCandidate[];
    }
  /** Between certain and hopeless: both candidates go to the user, side by side. */
  | {
      readonly kind: "review";
      readonly reason: "margin" | "uncertain";
      readonly top: ScoredCandidate;
      readonly runnerUp: ScoredCandidate | null;
      readonly eliminated: readonly VetoedCandidate[];
    }
  /** Nothing survives this candidate list; the ladder decides whether to retry. */
  | {
      readonly kind: "unresolved";
      readonly reason: "no_candidates" | "all_vetoed" | "below_floor";
      readonly best: ScoredCandidate | null;
      readonly eliminated: readonly VetoedCandidate[];
    };

function candidateIsrc(candidate: Candidate): string | null {
  return candidate.isrc === undefined || candidate.isrc === null ? null : normaliseIsrc(candidate.isrc);
}

/** Deterministic: total, then title, then id. Two runs never disagree. */
function compare(left: ScoredCandidate, right: ScoredCandidate): number {
  if (right.score.total !== left.score.total) return right.score.total - left.score.total;
  if (right.score.title !== left.score.title) return right.score.title - left.score.title;
  if (left.candidate.id === right.candidate.id) return 0;
  return left.candidate.id < right.candidate.id ? -1 : 1;
}

/**
 * Score one candidate list and decide. Vetoes are applied before ranking, so a
 * vetoed candidate can never be the winner even if it scores highest.
 */
export function decide(
  ocr: OcrRecording,
  candidates: readonly Candidate[],
  options: MatchOptions = {},
): MatchDecision {
  const eliminated: VetoedCandidate[] = [];
  const scored: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    const score = scoreCandidate(ocr, candidate);
    const veto = disqualifierFor(ocr, candidate);
    if (veto !== null) {
      eliminated.push({ candidate, score, veto });
      continue;
    }
    scored.push({ candidate, score });
  }

  const ranked = [...scored].sort(compare);
  const top = ranked[0] ?? null;
  const runnerUp = ranked[1] ?? null;

  if (top === null) {
    return {
      kind: "unresolved",
      reason: eliminated.length > 0 ? "all_vetoed" : "no_candidates",
      best: null,
      eliminated,
    };
  }

  // The one case where the margin does not apply: the recording is identified,
  // not guessed.
  const ocrIsrc = ocr.isrc === undefined || ocr.isrc === null ? null : normaliseIsrc(ocr.isrc);
  if (ocrIsrc !== null && candidateIsrc(top.candidate) === ocrIsrc) {
    return { kind: "accept", candidate: top.candidate, score: top.score, byIsrc: true, runnerUp, eliminated };
  }

  const acceptThreshold = options.acceptThreshold ?? ACCEPT_THRESHOLD;
  const margin = options.margin ?? MARGIN;
  const reviewFloor = options.reviewFloor ?? REVIEW_FLOOR;
  const gap = runnerUp === null ? Number.POSITIVE_INFINITY : top.score.total - runnerUp.score.total;

  if (top.score.total >= acceptThreshold && gap >= margin) {
    return { kind: "accept", candidate: top.candidate, score: top.score, byIsrc: false, runnerUp, eliminated };
  }

  if (top.score.total >= reviewFloor) {
    return {
      kind: "review",
      reason: top.score.total >= acceptThreshold ? "margin" : "uncertain",
      top,
      runnerUp,
      eliminated,
    };
  }

  return { kind: "unresolved", reason: "below_floor", best: top, eliminated };
}
