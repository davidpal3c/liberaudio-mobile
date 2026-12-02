/**
 * The query ladder: four shapes before anything is called unresolved
 * (DESIGN_REVIEW_v2 §2 R6, §5 tests 7 and 8).
 *
 *   1. title + artist, exactly as parsed.
 *   2. the same, with features/edition suffixes stripped and the artist's
 *      primary (first) credit only.
 *   3. the title alone, accepted only if the candidate's artist still scores.
 *   4. the artist's own top tracks, when the title did not match.
 *
 * `no_match` is nearly always a recall failure, not a catalogue fact, so the
 * ladder narrows the query instead of declaring the song absent. Every attempt
 * is returned, which is what makes an `unresolved` row actionable: the recap can
 * show which queries were tried.
 *
 * The search function is injected. Nothing here knows about Apple Music, and
 * nothing here writes: an `accept` is still only a proposal (SR-05 writes).
 */

import type {
  Candidate,
  MatchDecision,
  MatchOptions,
  OcrRecording,
  ScoredCandidate,
  VetoedCandidate,
} from "./matcher.ts";
import { decide, MARGIN, TITLE_ONLY_ARTIST_FLOOR } from "./matcher.ts";
import { normaliseTitle, primaryArtist } from "./normalise.ts";

export type QueryKind = "title_artist" | "title_only" | "artist_top_tracks";

export interface LadderQuery {
  /** 1–4, in escalation order. Part of the record, not just a counter. */
  readonly shape: 1 | 2 | 3 | 4;
  readonly kind: QueryKind;
  readonly title: string | null;
  readonly artist: string | null;
  /** What is actually sent to the search endpoint. */
  readonly text: string;
}

/**
 * One function, because the caller already switches on the shape: `kind` says
 * which endpoint the query belongs to, `shape` says why it is being tried.
 */
export type SearchFn = (query: LadderQuery) => readonly Candidate[] | Promise<readonly Candidate[]>;

export type LadderOutcome =
  | "accepted"
  | "review"
  | "no_candidates"
  | "all_vetoed"
  | "below_floor"
  /** Shape 3 found a title hit whose artist could not carry it. */
  | "artist_floor_failed"
  /** A later shape matched, but an earlier shape had already seen a tie. */
  | "held_for_review";

export interface LadderAttempt {
  readonly query: LadderQuery;
  /** How many candidates the search returned — an empty shape and a vetoed one differ. */
  readonly candidates: number;
  readonly outcome: LadderOutcome;
}

export interface LadderResult {
  readonly decision: MatchDecision;
  /** Every query tried, in order. Persist this on an `unresolved` row. */
  readonly attempts: readonly LadderAttempt[];
}

/**
 * All four shapes, built up front and never skipped. Shape 2 repeats shape 1
 * when the OCR text is already clean; one extra search is cheaper than reasoning
 * about which shapes were omitted, and a stable four-attempt record is what
 * makes test 8 checkable.
 */
export function queryLadder(ocr: OcrRecording): readonly LadderQuery[] {
  const parsedTitle = ocr.title.trim();
  const parsedArtist = ocr.artist.trim();
  const strippedTitle = normaliseTitle(ocr.title);
  const primary = primaryArtist(ocr.artist);

  return [
    {
      shape: 1,
      kind: "title_artist",
      title: parsedTitle,
      artist: parsedArtist,
      text: `${parsedArtist} ${parsedTitle}`.trim(),
    },
    {
      shape: 2,
      kind: "title_artist",
      title: strippedTitle,
      artist: primary,
      text: `${primary} ${strippedTitle}`.trim(),
    },
    { shape: 3, kind: "title_only", title: strippedTitle, artist: null, text: strippedTitle },
    { shape: 4, kind: "artist_top_tracks", title: null, artist: primary, text: primary },
  ];
}

function better(candidate: ScoredCandidate, current: ScoredCandidate | null): boolean {
  if (current === null) return true;
  if (candidate.score.total !== current.score.total) return candidate.score.total > current.score.total;
  return candidate.candidate.id < current.candidate.id;
}

/**
 * Run the ladder, stopping at the first `accept`. A `review` is remembered and
 * carried to the end: a later shape may resolve the recording, but if none does,
 * the ambiguity is surfaced rather than discarded or guessed.
 */
export async function resolve(
  ocr: OcrRecording,
  search: SearchFn,
  options: MatchOptions = {},
): Promise<LadderResult> {
  const attempts: LadderAttempt[] = [];
  /** Every candidate a veto removed, across shapes: a skip must stay inspectable. */
  const eliminated: VetoedCandidate[] = [];
  let bestReview: ScoredCandidate | null = null;
  let reviewDecision: Extract<MatchDecision, { kind: "review" }> | null = null;
  let bestScored: ScoredCandidate | null = null;
  let sawVeto = false;

  for (const query of queryLadder(ocr)) {
    const candidates = await search(query);
    const decision = decide(ocr, candidates, options);
    eliminated.push(...decision.eliminated);

    if (decision.kind === "accept") {
      const artistTooWeak =
        query.kind === "title_only" &&
        !decision.byIsrc &&
        decision.score.artist < TITLE_ONLY_ARTIST_FLOOR;

      // An earlier tie is not resolved by a later query returning fewer
      // candidates: the same two recordings do not disambiguate themselves.
      // Only a materially better match (R7's rule for tombstones) overrides it.
      const material = options.margin ?? MARGIN;
      const outranksReview =
        reviewDecision === null || decision.score.total - reviewDecision.top.score.total >= material;

      if (!artistTooWeak && outranksReview) {
        attempts.push({ query, candidates: candidates.length, outcome: "accepted" });
        return { decision, attempts };
      }

      if (!artistTooWeak) {
        attempts.push({ query, candidates: candidates.length, outcome: "held_for_review" });
        continue;
      }

      // The title matched and the artist did not, which is how a cover wins a
      // title-only search. Never accept it; keep it as a review candidate.
      attempts.push({ query, candidates: candidates.length, outcome: "artist_floor_failed" });
      const top: ScoredCandidate = { candidate: decision.candidate, score: decision.score };
      if (better(top, bestReview)) {
        bestReview = top;
        reviewDecision = {
          kind: "review",
          reason: "uncertain",
          top,
          runnerUp: decision.runnerUp,
          eliminated: decision.eliminated,
        };
      }
      continue;
    }

    if (decision.kind === "review") {
      attempts.push({ query, candidates: candidates.length, outcome: "review" });
      if (better(decision.top, bestReview) || reviewDecision === null) {
        bestReview = decision.top;
        reviewDecision = decision;
      }
      continue;
    }

    attempts.push({ query, candidates: candidates.length, outcome: decision.reason });
    if (decision.reason === "all_vetoed") sawVeto = true;
    if (decision.best !== null && better(decision.best, bestScored)) bestScored = decision.best;
  }

  if (reviewDecision !== null) return { decision: reviewDecision, attempts };

  const reason: "no_candidates" | "all_vetoed" | "below_floor" = sawVeto
    ? "all_vetoed"
    : bestScored !== null
      ? "below_floor"
      : "no_candidates";

  return { decision: { kind: "unresolved", reason, best: bestScored, eliminated }, attempts };
}
