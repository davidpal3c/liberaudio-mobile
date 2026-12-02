/**
 * SR-04's ladder evidence, persisted on the rescue row (SR-05).
 *
 * A row that ends `unresolved` has to explain itself: which four queries were
 * tried, what each returned, and which candidates a veto removed. That is
 * contract 1 — a skip must stay inspectable — so the evidence is stored with
 * the row rather than derived again later against a catalogue that may have
 * changed.
 *
 * It is JSON text in two columns, because it is always read with its row (the
 * recap renders it) and never queried across rows. Reads are validated: half a
 * record is worse than an honest error, so corrupt evidence throws instead of
 * rendering a partial explanation.
 */

import type { Candidate, MatchScore, VetoReason, VetoedCandidate } from "./matcher.ts";
import type { LadderAttempt, LadderOutcome, LadderQuery, QueryKind } from "./query.ts";
import type { LedgerDatabase } from "./schema.ts";

export interface MatchEvidence {
  readonly attempts: readonly LadderAttempt[];
  readonly eliminated: readonly VetoedCandidate[];
}

/** The row's evidence exists but is not something this build can read. */
export class CorruptMatchEvidenceError extends Error {
  readonly rescueId: number;
  readonly detail: string;

  constructor(rescueId: number, detail: string) {
    super(
      `Rescue ${rescueId} has match evidence this build cannot read (${detail}). ` +
        "Refusing to show a partial explanation.",
    );
    this.name = "CorruptMatchEvidenceError";
    this.rescueId = rescueId;
    this.detail = detail;
  }
}

const QUERY_KINDS: readonly QueryKind[] = ["title_artist", "title_only", "artist_top_tracks"];
const OUTCOMES: readonly LadderOutcome[] = [
  "accepted",
  "review",
  "no_candidates",
  "all_vetoed",
  "below_floor",
  "artist_floor_failed",
  "held_for_review",
];
const VETO_REASONS: readonly VetoReason[] = [
  "karaoke",
  "in the style of",
  "made famous by",
  "tribute",
  "instrumental",
  "8-bit",
  "lullaby",
  "cover",
  "live",
  "remix",
];

function fail(rescueId: number, detail: string): never {
  throw new CorruptMatchEvidenceError(rescueId, detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(rescueId: number, value: unknown, what: string): string {
  if (typeof value !== "string") fail(rescueId, `${what} is not a string`);
  return value;
}

function nullableText(rescueId: number, value: unknown, what: string): string | null {
  if (value === null || value === undefined) return null;
  return text(rescueId, value, what);
}

function number(rescueId: number, value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(rescueId, `${what} is not a number`);
  return value;
}

function array(rescueId: number, value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) fail(rescueId, `${what} is not an array`);
  return value;
}

function candidate(rescueId: number, raw: unknown, what: string): Candidate {
  if (!isRecord(raw)) fail(rescueId, `${what} is not an object`);
  return {
    id: text(rescueId, raw.id, `${what}.id`),
    title: text(rescueId, raw.title, `${what}.title`),
    artist: text(rescueId, raw.artist, `${what}.artist`),
    album: nullableText(rescueId, raw.album, `${what}.album`),
    isrc: nullableText(rescueId, raw.isrc, `${what}.isrc`),
  };
}

function score(rescueId: number, raw: unknown, what: string): MatchScore {
  if (!isRecord(raw)) fail(rescueId, `${what} is not an object`);
  const album = raw.album === null || raw.album === undefined ? null : number(rescueId, raw.album, `${what}.album`);
  return {
    title: number(rescueId, raw.title, `${what}.title`),
    artist: number(rescueId, raw.artist, `${what}.artist`),
    album,
    total: number(rescueId, raw.total, `${what}.total`),
  };
}

function choice<T extends string>(rescueId: number, raw: unknown, allowed: readonly T[], what: string): T {
  const value = text(rescueId, raw, what);
  const found = allowed.find((entry) => entry === value);
  if (found === undefined) fail(rescueId, `${what} is "${value}", which this build does not know`);
  return found;
}

function query(rescueId: number, raw: unknown, what: string): LadderQuery {
  if (!isRecord(raw)) fail(rescueId, `${what} is not an object`);
  const shape = number(rescueId, raw.shape, `${what}.shape`);
  if (shape !== 1 && shape !== 2 && shape !== 3 && shape !== 4) fail(rescueId, `${what}.shape is ${shape}`);
  return {
    shape,
    kind: choice(rescueId, raw.kind, QUERY_KINDS, `${what}.kind`),
    title: nullableText(rescueId, raw.title, `${what}.title`),
    artist: nullableText(rescueId, raw.artist, `${what}.artist`),
    text: text(rescueId, raw.text, `${what}.text`),
  };
}

function attempt(rescueId: number, raw: unknown, what: string): LadderAttempt {
  if (!isRecord(raw)) fail(rescueId, `${what} is not an object`);
  return {
    query: query(rescueId, raw.query, `${what}.query`),
    candidates: number(rescueId, raw.candidates, `${what}.candidates`),
    outcome: choice(rescueId, raw.outcome, OUTCOMES, `${what}.outcome`),
  };
}

function vetoed(rescueId: number, raw: unknown, what: string): VetoedCandidate {
  if (!isRecord(raw)) fail(rescueId, `${what} is not an object`);
  return {
    candidate: candidate(rescueId, raw.candidate, `${what}.candidate`),
    score: score(rescueId, raw.score, `${what}.score`),
    veto: choice(rescueId, raw.veto, VETO_REASONS, `${what}.veto`),
  };
}

function parse(rescueId: number, attemptsText: string, eliminatedText: string): MatchEvidence {
  let rawAttempts: unknown;
  let rawEliminated: unknown;
  try {
    rawAttempts = JSON.parse(attemptsText);
    rawEliminated = JSON.parse(eliminatedText);
  } catch {
    fail(rescueId, "the stored JSON does not parse");
  }

  const attempts = array(rescueId, rawAttempts, "attempts").map((entry, index) =>
    attempt(rescueId, entry, `attempts[${index}]`),
  );
  const eliminated = array(rescueId, rawEliminated, "eliminated").map((entry, index) =>
    vetoed(rescueId, entry, `eliminated[${index}]`),
  );
  return { attempts, eliminated };
}

/** Store the ladder's record on one row. Throws if the row does not exist. */
export function saveMatchEvidence(db: LedgerDatabase, rescueId: number, evidence: MatchEvidence): void {
  const result = db
    .prepare("update rescue set match_attempts = ?, match_eliminated = ? where id = ?")
    .run(JSON.stringify(evidence.attempts), JSON.stringify(evidence.eliminated), rescueId);
  if (Number(result.changes) === 0) throw new Error(`No rescue ${rescueId} to attach match evidence to`);
}

/** The stored evidence, typed, or null when the row has none. */
export function readMatchEvidence(db: LedgerDatabase, rescueId: number): MatchEvidence | null {
  const raw = db
    .prepare("select match_attempts, match_eliminated from rescue where id = ?")
    .get(rescueId) as { match_attempts?: unknown; match_eliminated?: unknown } | undefined;

  if (raw === undefined) throw new Error(`No rescue ${rescueId}`);
  const attempts = raw.match_attempts;
  const eliminated = raw.match_eliminated;

  if (attempts === null || attempts === undefined) {
    if (eliminated === null || eliminated === undefined) return null;
    fail(rescueId, "there are no attempts but there are eliminated candidates");
  }
  if (eliminated === null || eliminated === undefined) {
    fail(rescueId, "there are attempts but no eliminated list");
  }

  return parse(rescueId, text(rescueId, attempts, "match_attempts"), text(rescueId, eliminated, "match_eliminated"));
}
