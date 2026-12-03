/**
 * The scan session: review → write → recap for one `(provider, playlist)`
 * scope (DESIGN_REVIEW_v2 §5; spec §6.2).
 *
 * Three phases, three functions, one scope:
 *
 *   1. `planSession` — dedupe, refuse what the user already said no to, run the
 *      four-shape ladder, and persist a row for every candidate that matched or
 *      did not. **Every row it creates gets its ladder evidence** with
 *      `saveMatchEvidence`, so an unresolved row can explain itself later
 *      (contract 1).
 *   2. `writeSession` — approve, run the queue, then reconcile with the clocks
 *      the ledger keeps. Reconcile is never handed a guess: `writeTimesFor` and
 *      `lastWriteAt` come from `queue.ts`, and a write that is still
 *      propagating leaves its rows `too_recent` instead of manufacturing drift
 *      (contract 4).
 *   3. `recapSession` / `recapScope` — the arithmetic the recap screen renders,
 *      derived from the ledger rather than from this process's memory, so a
 *      resumed run accounts for the interrupted one:
 *
 *        written + skipped + blocked + unresolved === candidates
 *
 *      D21 settled what that total is scoped to: the whole `(provider,
 *      playlist)` ledger plus every refusal still standing, so two runs over
 *      the same scope cannot report different numbers. A batch's own result is
 *      its plan, not the recap.
 *
 * Ambiguous matches are never written and never approved. A fresh pass keeps
 * them out of the ledger entirely — a `proposed` row is writable by the queue
 * (SR-05's re-offer path), so persisting "needs your call" would let a relaunch
 * write the exact thing test §5.5 forbids. A row that already existed is parked
 * in `needs_review`, which no write path admits, and a rescan revives it so the
 * two-candidate list is derived again rather than lost (contract 1).
 */

import { recordingIdentity } from "./identity.ts";
import type { RescueRow, RescueState } from "./ledger.ts";
import { findRescue, insertRescue, listRescues } from "./ledger.ts";
import { saveMatchEvidence } from "./match-evidence.ts";
import type { Candidate, MatchOptions, MatchScore, ScoredCandidate, VetoedCandidate } from "./matcher.ts";
import type { LadderAttempt, SearchFn } from "./query.ts";
import { resolve } from "./query.ts";
import type { Membership, QueueOptions, QueueReport, QueueScope, RescueProvider } from "./queue.ts";
import { lastWriteAt, reconcileWithRefunds, runQueue, writeTimesFor } from "./queue.ts";
import type { ReconcileReport } from "./reconcile.ts";
import type { LedgerDatabase } from "./schema.ts";
import { liftTombstone, tombstoneFor } from "./tombstone.ts";

/** One recording as the screenshot parser hand it over. */
export interface ScanCandidate {
  /** Stable within a batch; the screenshot it came from. */
  readonly candidateId: string;
  readonly artist: string;
  readonly title: string;
  readonly album?: string | null;
  /** Only when the parser read one (or a previous match supplied it). */
  readonly isrc?: string | null;
}

/**
 * The liber-lib index, as the session needs it (review §6 U2; SR-08 builds the
 * real import). A prior, never a filter: absent means the app behaves as if the
 * user never imported anything.
 */
export interface OwnedIndex {
  readonly size: number;
  has(fields: {
    readonly artist: string;
    readonly title: string;
    readonly isrc: string | null;
  }): boolean;
}

/** What the session needs from a provider: a catalogue search and a writer. */
export interface SessionProvider extends RescueProvider {
  readonly search: SearchFn;
}

export type SessionSkipReason =
  | "duplicate"
  | "already_handled"
  | "already_owned"
  | "rejected"
  | "needs_review";

export interface SessionSkip {
  readonly candidateId: string;
  readonly artist: string;
  readonly title: string;
  readonly reason: SessionSkipReason;
  /** Human-readable, for the recap row's second line. */
  readonly detail: string;
  /** The row this candidate is accounted by, when one exists. */
  readonly rowId: number | null;
}

export interface AcceptedMatch {
  readonly candidateId: string;
  readonly rowId: number;
  readonly candidate: Candidate;
  readonly score: MatchScore;
  readonly byIsrc: boolean;
  readonly runnerUp: ScoredCandidate | null;
  readonly eliminated: readonly VetoedCandidate[];
  readonly attempts: readonly LadderAttempt[];
}

export interface ReviewMatch {
  readonly candidateId: string;
  /** The parsed recording, so a choice can be persisted without the plan. */
  readonly candidate: ScanCandidate;
  readonly artist: string;
  readonly title: string;
  readonly reason: "margin" | "uncertain";
  /** Both sides, so the screen can show them side by side (§5.5). */
  readonly top: ScoredCandidate;
  readonly runnerUp: ScoredCandidate | null;
  readonly eliminated: readonly VetoedCandidate[];
  readonly attempts: readonly LadderAttempt[];
}

export interface UnresolvedMatch {
  readonly candidateId: string;
  readonly rowId: number;
  readonly reason: "no_candidates" | "all_vetoed" | "below_floor";
  readonly best: ScoredCandidate | null;
  readonly eliminated: readonly VetoedCandidate[];
  readonly attempts: readonly LadderAttempt[];
}

export interface RescuePlan {
  readonly scope: QueueScope;
  /** Set when the caller supplied one; skips are stored under it (D19). */
  readonly scanId: string | null;
  readonly skips: readonly SessionSkip[];
  readonly accepted: readonly AcceptedMatch[];
  readonly review: readonly ReviewMatch[];
  readonly unresolved: readonly UnresolvedMatch[];
  /** Rows this plan approved for writing; empty in a review-only pass. */
  readonly approved: readonly number[];
}

export interface SessionOptions extends QueueOptions {
  readonly scope: QueueScope;
  /** When set, every refusal is written to `scan_skip` under this id (D19). */
  readonly scanId?: string;
  /** `false` proposes without approving — the review screen's mode. */
  readonly approve?: boolean;
  readonly owned?: OwnedIndex;
  readonly match?: MatchOptions;
  readonly settleMs?: number;
}

export interface Recap {
  readonly candidates: number;
  readonly written: number;
  readonly skipped: number;
  readonly blocked: number;
  readonly unresolved: number;
  readonly skips: readonly SessionSkip[];
  /** `written + skipped + blocked + unresolved === candidates`. */
  readonly balances: boolean;
}

export interface WriteSummary {
  readonly report: QueueReport;
  readonly reconcile: ReconcileReport;
  readonly refunded: number;
  readonly recap: Recap;
}

export interface RecordedSkip extends SessionSkip {
  readonly id: number;
  readonly scanId: string;
  readonly album: string | null;
  readonly isrc: string | null;
  readonly createdAt: number;
  readonly undoneAt: number | null;
}

export type SkipUndoAction = "replan" | "choose" | "inspect_only" | "already_undone";

/** What the screen should do with a skip once it is reversed (D19). */
export interface SkipUndo {
  readonly skip: RecordedSkip;
  readonly action: SkipUndoAction;
  readonly candidate: ScanCandidate;
}

/** A review choice that is not one of the pair's own candidates. */
export class UnknownReviewChoiceError extends Error {
  readonly candidateId: string;
  readonly providerTrackId: string;

  constructor(candidateId: string, providerTrackId: string) {
    super(
      `Candidate ${candidateId} did not surface ${providerTrackId}; only a review's own candidates can be chosen.`,
    );
    this.name = "UnknownReviewChoiceError";
    this.candidateId = candidateId;
    this.providerTrackId = providerTrackId;
  }
}

function skipOf(
  candidate: ScanCandidate,
  reason: SessionSkipReason,
  detail: string,
  rowId: number | null,
): SessionSkip {
  return { candidateId: candidate.candidateId, artist: candidate.artist, title: candidate.title, reason, detail, rowId };
}

/**
 * Create or refresh the row a decision belongs to. `providerTrackId` is null
 * only for an unresolved candidate: the row exists so the ladder's four
 * attempts are inspectable, not so it can be written.
 */
function persistRow(
  db: LedgerDatabase,
  existing: RescueRow | undefined,
  candidate: ScanCandidate,
  isrc: string | null,
  scope: QueueScope,
  state: RescueState,
  providerTrackId: string | null,
  now: number,
): number {
  if (existing !== undefined) {
    db.prepare(
      "update rescue set provider_track_id = ?, album = ?, state = ?, last_error = null, error_kind = null where id = ?",
    ).run(providerTrackId, candidate.album ?? null, state, existing.id);
    return existing.id;
  }
  return insertRescue(db, {
    artist: candidate.artist,
    title: candidate.title,
    isrc,
    album: candidate.album ?? null,
    provider: scope.provider,
    playlistRef: scope.playlistRef ?? null,
    providerTrackId,
    state,
    firstSeenAt: now,
  }).id;
}

/**
 * Review one batch. Returns everything the screen needs and persists every row
 * the batch decided on, each with its evidence. Idempotent for a rescan: a
 * recording already in the ledger is a visible skip, not a second row.
 */
export async function planSession(
  db: LedgerDatabase,
  provider: SessionProvider,
  candidates: readonly ScanCandidate[],
  options: SessionOptions,
): Promise<RescuePlan> {
  const scope = options.scope;
  const approve = options.approve !== false;
  const now = options.now();
  const playlistRef = scope.playlistRef ?? null;
  const seen = new Set<string>();
  const skips: SessionSkip[] = [];
  const accepted: AcceptedMatch[] = [];
  const review: ReviewMatch[] = [];
  const unresolved: UnresolvedMatch[] = [];
  const approved: number[] = [];

  for (const candidate of candidates) {
    const identity = recordingIdentity({
      title: candidate.title,
      artist: candidate.artist,
      isrc: candidate.isrc ?? null,
    });

    // Two screenshots of the same song are one rescue (§5.1).
    if (seen.has(identity.key)) {
      skips.push(skipOf(candidate, "duplicate", "the same recording appears more than once in this batch", null));
      continue;
    }
    seen.add(identity.key);

    let existing = findRescue(db, {
      artist: candidate.artist,
      title: candidate.title,
      isrc: candidate.isrc ?? null,
      provider: scope.provider,
      playlistRef,
    });

    const tombstone = tombstoneFor(db, identity.contentKey, now);
    if (tombstone !== undefined) {
      skips.push(
        skipOf(candidate, "rejected", `you rejected this match; it stays out until it expires`, existing?.id ?? null),
      );
      continue;
    }

    // A `proposed` row with no provider id is an unresolved candidate: a rescan
    // is its retry. A `proposed` row *with* an id came from review mode and is
    // deliberately not re-proposed until the user decides (D17).
    const unresolvedRow =
      existing !== undefined && existing.state === "proposed" && existing.providerTrackId === null;
    if (
      existing !== undefined &&
      !unresolvedRow &&
      existing.state !== "rejected" &&
      existing.state !== "needs_review"
    ) {
      skips.push(skipOf(candidate, "already_handled", `already ${existing.state} in the ledger`, existing.id));
      continue;
    }

    // An expired refusal (R7) or an unanswered ambiguity is a question again:
    // the catalogue may have changed under a row the user never decided.
    if (existing !== undefined) {
      db.prepare("update rescue set state = 'proposed' where id = ?").run(existing.id);
      existing = findRescue(db, {
        artist: candidate.artist,
        title: candidate.title,
        isrc: candidate.isrc ?? null,
        provider: scope.provider,
        playlistRef,
      });
    }

    // The owned index answers every candidate that reaches the search, not only
    // a fresh one (D21). A row left `proposed` with no provider id is an
    // unresolved retry, and a snapshot imported since then is exactly the
    // answer that retry was waiting for: skipping here writes nothing, creates
    // no second row, and leaves the row retryable if the snapshot goes away.
    if (
      options.owned?.has({
        artist: candidate.artist,
        title: candidate.title,
        isrc: identity.isrc,
      }) === true
    ) {
      skips.push(
        skipOf(candidate, "already_owned", "your library snapshot says you already own this", existing?.id ?? null),
      );
      continue;
    }

    const result = await resolve(
      {
        title: candidate.title,
        artist: candidate.artist,
        album: candidate.album ?? null,
        isrc: identity.isrc,
      },
      provider.search,
      options.match,
    );
    const decision = result.decision;

    if (decision.kind === "accept") {
      const rowId = persistRow(
        db,
        existing,
        candidate,
        identity.isrc,
        scope,
        approve ? "approved" : "proposed",
        decision.candidate.id,
        now,
      );
      saveMatchEvidence(db, rowId, { attempts: result.attempts, eliminated: decision.eliminated });
      if (approve) approved.push(rowId);
      accepted.push({
        candidateId: candidate.candidateId,
        rowId,
        candidate: decision.candidate,
        score: decision.score,
        byIsrc: decision.byIsrc,
        runnerUp: decision.runnerUp,
        eliminated: decision.eliminated,
        attempts: result.attempts,
      });
      continue;
    }

    if (decision.kind === "review") {
      // Never written, never `approved`: a `proposed` row is writable by the
      // queue, and this is the one case the product says must not be written
      // without the user (§5.5). An existing row becomes `needs_review` — its
      // own state, because "the user said no" is `rejected` and this is not
      // that — and keeps its evidence so the pair is still explainable.
      if (existing !== undefined) {
        db.prepare("update rescue set state = 'needs_review' where id = ?").run(existing.id);
        saveMatchEvidence(db, existing.id, { attempts: result.attempts, eliminated: decision.eliminated });
      }
      review.push({
        candidateId: candidate.candidateId,
        candidate,
        artist: candidate.artist,
        title: candidate.title,
        reason: decision.reason,
        top: decision.top,
        runnerUp: decision.runnerUp,
        eliminated: decision.eliminated,
        attempts: result.attempts,
      });
      skips.push(
        skipOf(
          candidate,
          "needs_review",
          decision.reason === "margin"
            ? "two candidates are too close to choose for you"
            : "the match is plausible but not certain",
          existing?.id ?? null,
        ),
      );
      continue;
    }

    const rowId = persistRow(db, existing, candidate, identity.isrc, scope, "proposed", null, now);
    saveMatchEvidence(db, rowId, { attempts: result.attempts, eliminated: decision.eliminated });
    unresolved.push({
      candidateId: candidate.candidateId,
      rowId,
      reason: decision.reason,
      best: decision.best,
      eliminated: decision.eliminated,
      attempts: result.attempts,
    });
  }

  if (options.scanId !== undefined) {
    recordSkips(db, options.scanId, scope, skips, candidates, now);
  }

  return {
    scope,
    scanId: options.scanId ?? null,
    skips,
    accepted,
    review,
    unresolved,
    approved,
  };
}

/**
 * Reconcile one scope, with the clocks from the ledger. A caller must not
 * assemble `writeTimes` itself: the row's `written_at` is the only honest
 * source (SR-05), and a missing clock turns a propagation delay into a
 * fabricated user deletion (contract 4).
 */
export async function reconcileSession(
  db: LedgerDatabase,
  provider: RescueProvider,
  options: SessionOptions,
): Promise<{ report: ReconcileReport; refunded: number }> {
  const scope = options.scope;
  const membership: Membership = await provider.membership({
    provider: scope.provider,
    playlistRef: scope.playlistRef ?? null,
  });

  // Reconcile only asks about ids the ledger knows, so the membership set can
  // be built from the rows rather than requiring a dump of the whole playlist.
  const members = new Set<string>();
  for (const row of listRescues(db, scope)) {
    if (row.providerTrackId !== null && membership.has(row.providerTrackId)) members.add(row.providerTrackId);
  }

  return reconcileWithRefunds(db, {
    provider: scope.provider,
    playlistRef: scope.playlistRef ?? null,
    members,
    now: options.now(),
    writeTimes: writeTimesFor(db, scope),
    lastWriteAt: lastWriteAt(db, scope) ?? undefined,
    settleMs: options.settleMs,
  });
}

/**
 * The recap, derived from the ledger. `skips` are the refusals still standing
 * in the scope; only the ones without a row add to the candidate count, so a
 * rejection that has a `rejected` row is counted once.
 *
 * One exception, and it is the owned retry (D21): the row it refuses stays
 * `proposed` so a snapshot that goes away leaves it retryable, which means its
 * state alone would count it unresolved while its skip already accounts for
 * it. The skip wins there; otherwise one candidate would count twice.
 */
export function recapSession(
  db: LedgerDatabase,
  scope: QueueScope,
  skips: readonly SessionSkip[] = [],
): Recap {
  const rows = listRescues(db, scope);
  const fresh = skips.filter((skip) => skip.rowId === null);
  const ownedBySkip = new Set<number>();
  for (const skip of skips) {
    if (skip.reason === "already_owned" && skip.rowId !== null) ownedBySkip.add(skip.rowId);
  }

  let written = 0;
  let blocked = 0;
  let skippedRows = 0;
  let unresolved = 0;
  for (const row of rows) {
    if (row.state === "written") written += 1;
    // A provider that will not take the track is blocked, not unresolved: the
    // match was right and there is nothing for the user to pick again.
    else if (row.state === "blocked" || row.state === "failed") blocked += 1;
    else if (row.state === "rejected" || row.state === "needs_review" || row.state === "removed_by_user")
      skippedRows += 1;
    else if (ownedBySkip.has(row.id)) skippedRows += 1;
    else unresolved += 1;
  }

  const skipped = skippedRows + fresh.length;
  const candidates = rows.length + fresh.length;
  return {
    candidates,
    written,
    skipped,
    blocked,
    unresolved,
    skips,
    balances: written + skipped + blocked + unresolved === candidates,
  };
}

/**
 * The rows a relaunch may write: approved ones, plus any left mid-write for
 * `recoverInFlight` to resolve. `proposed` is excluded on purpose — it is a
 * match the user has not approved or an unresolved row, and a relaunch must
 * never turn review mode into auto-add (§5.5).
 */
export function writableRowIds(db: LedgerDatabase, scope: QueueScope): Set<number> {
  return new Set(
    listRescues(db, scope)
      .filter((row) => row.state === "approved" || row.state === "writing")
      .filter((row) => row.providerTrackId !== null)
      .map((row) => row.id),
  );
}

/** Write one plan: only its approved rows, then reconcile, then recount. */
export async function writeSession(
  db: LedgerDatabase,
  provider: SessionProvider,
  plan: RescuePlan,
  options: SessionOptions,
): Promise<WriteSummary> {
  const report = await runQueue(db, plan.scope, provider, options, {
    onlyIds: new Set(plan.approved),
  });
  const { report: reconciled, refunded } = await reconcileSession(db, provider, options);
  const recap =
    plan.scanId === null ? recapSession(db, plan.scope, plan.skips) : recapScope(db, plan.scope);
  return { report, reconcile: reconciled, refunded, recap };
}

/**
 * The relaunch path: no plan survived the process, so the ledger is the plan.
 * Rows without a provider id are skipped — they were never writable, and
 * handing them to the queue would only record an attempt that could not happen.
 */
export async function resumeSession(
  db: LedgerDatabase,
  provider: SessionProvider,
  options: SessionOptions,
): Promise<WriteSummary> {
  const report = await runQueue(db, options.scope, provider, options, {
    onlyIds: writableRowIds(db, options.scope),
  });
  const { report: reconciled, refunded } = await reconcileSession(db, provider, options);
  return {
    report,
    reconcile: reconciled,
    refunded,
    recap: recapScope(db, options.scope),
  };
}

/**
 * Durable skips (D19). A plan's refusals become rows, not the caller's memory:
 * a recap read after a relaunch has to account for the same candidates.
 *
 * `scan` takes a row even when a scan refused nothing, so `recapScan` can tell
 * a clean scan from "the last scan that happened to skip something".
 */
const SKIP_COLUMNS =
  "id, scan_id, candidate_id, artist, title, album, isrc, reason, detail, row_id, created_at, undone_at";

const SKIP_REASONS: readonly SessionSkipReason[] = [
  "duplicate",
  "already_handled",
  "already_owned",
  "rejected",
  "needs_review",
];

function skipReason(value: unknown): SessionSkipReason {
  const text = String(value);
  const found = SKIP_REASONS.find((reason) => reason === text);
  if (found === undefined) throw new Error(`Unknown scan skip reason: ${text}`);
  return found;
}

function toRecordedSkip(raw: unknown): RecordedSkip {
  const row = raw as Record<string, unknown>;
  const rowId = row.row_id;
  const undoneAt = row.undone_at;
  return {
    id: Number(row.id),
    scanId: String(row.scan_id),
    candidateId: String(row.candidate_id),
    artist: String(row.artist),
    title: String(row.title),
    album: typeof row.album === "string" ? row.album : null,
    isrc: typeof row.isrc === "string" ? row.isrc : null,
    reason: skipReason(row.reason),
    detail: String(row.detail),
    rowId: rowId === null || rowId === undefined ? null : Number(rowId),
    createdAt: Number(row.created_at),
    undoneAt: undoneAt === null || undoneAt === undefined ? null : Number(undoneAt),
  };
}

/** Persist one scan and its refusals. Idempotent for the same `(scan, candidate)`. */
export function recordSkips(
  db: LedgerDatabase,
  scanId: string,
  scope: QueueScope,
  skips: readonly SessionSkip[],
  candidates: readonly ScanCandidate[],
  now: number,
): void {
  const byId = new Map(candidates.map((candidate) => [candidate.candidateId, candidate]));

  db.exec("begin");
  try {
    db.prepare(
      "insert or ignore into scan (scan_id, provider, playlist_ref, started_at) values (?, ?, ?, ?)",
    ).run(scanId, scope.provider, scope.playlistRef ?? null, now);

    const insert = db.prepare(
      "insert or ignore into scan_skip " +
        "(scan_id, candidate_id, artist, title, album, isrc, reason, detail, row_id, created_at) " +
        "values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const skip of skips) {
      const candidate = byId.get(skip.candidateId);
      insert.run(
        scanId,
        skip.candidateId,
        skip.artist,
        skip.title,
        candidate?.album ?? null,
        candidate?.isrc ?? null,
        skip.reason,
        skip.detail,
        skip.rowId,
        now,
      );
    }

    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

/** Every refusal of one scan, oldest first, including ones since undone. */
export function listSkips(db: LedgerDatabase, scanId: string): RecordedSkip[] {
  return db
    .prepare(`select ${SKIP_COLUMNS} from scan_skip where scan_id = ? order by id`)
    .all(scanId)
    .map(toRecordedSkip);
}

function getSkip(db: LedgerDatabase, skipId: number): RecordedSkip | undefined {
  const raw = db.prepare(`select ${SKIP_COLUMNS} from scan_skip where id = ?`).get(skipId);
  return raw === undefined ? undefined : toRecordedSkip(raw);
}

/** The most recent scan for a scope, even if it refused nothing. */
export function latestScanId(db: LedgerDatabase, scope: QueueScope): string | null {
  const raw = db
    .prepare(
      "select scan_id from scan where provider = ? and ifnull(playlist_ref, '') = ? " +
        "order by started_at desc, rowid desc limit 1",
    )
    .get(scope.provider, scope.playlistRef ?? "");
  if (raw === undefined) return null;
  return String((raw as { scan_id: unknown }).scan_id);
}

/**
 * Every refusal still standing in one scope, across all of its scans. Undone
 * skips are excluded: the row they became counts in their place.
 */
export function listScopeSkips(db: LedgerDatabase, scope: QueueScope): RecordedSkip[] {
  return db
    .prepare(
      `select ${SKIP_COLUMNS} from scan_skip where undone_at is null and scan_id in ` +
        "(select scan_id from scan where provider = ? and ifnull(playlist_ref, '') = ?) order by id",
    )
    .all(scope.provider, scope.playlistRef ?? "")
    .map(toRecordedSkip);
}

/**
 * The recap the screen shows, settled as **cumulative** (D21): the scope's
 * ledger, not the last batch. That is what makes a relaunch honest — the
 * process has no plan, and the numbers must not change because of it — and it
 * is why the screen labels this as the playlist's account rather than as "this
 * scan". A scan's own counts are the plan it produced.
 */
export function recapScope(db: LedgerDatabase, scope: QueueScope): Recap {
  return recapSession(db, scope, listScopeSkips(db, scope));
}

/**
 * Persist a review choice (D19). The chosen candidate must be one the matcher
 * surfaced for this pair — the top, the runner-up, or a vetoed candidate the
 * user admitted with "show anyway" (D11). The row lands `approved`, so only the
 * normal queue path can write it.
 */
export function decideReview(
  db: LedgerDatabase,
  review: ReviewMatch,
  chosen: Candidate,
  input: { readonly scope: QueueScope; readonly now: number },
): number {
  const allowed = new Set<string>([
    review.top.candidate.id,
    ...(review.runnerUp === null ? [] : [review.runnerUp.candidate.id]),
    ...review.eliminated.map((entry) => entry.candidate.id),
  ]);
  if (!allowed.has(chosen.id)) throw new UnknownReviewChoiceError(review.candidateId, chosen.id);

  const scope = input.scope;
  const identity = recordingIdentity({
    title: review.candidate.title,
    artist: review.candidate.artist,
    isrc: review.candidate.isrc ?? null,
  });
  const existing = findRescue(db, {
    artist: review.candidate.artist,
    title: review.candidate.title,
    isrc: review.candidate.isrc ?? null,
    provider: scope.provider,
    playlistRef: scope.playlistRef ?? null,
  });
  if (existing !== undefined && (existing.state === "written" || existing.state === "writing")) {
    throw new Error(
      `Rescue ${existing.id} is already ${existing.state}; a review decision only applies to a pending row.`,
    );
  }

  db.exec("begin");
  try {
    const rowId = persistRow(
      db,
      existing,
      review.candidate,
      identity.isrc,
      scope,
      "approved",
      chosen.id,
      input.now,
    );
    saveMatchEvidence(db, rowId, { attempts: review.attempts, eliminated: review.eliminated });

    // The pair is answered, so its skip stops counting. Both rows stay: the
    // audit trail is the point.
    db.prepare(
      "update scan_skip set undone_at = ? where candidate_id = ? and reason = 'needs_review' " +
        "and undone_at is null and scan_id in " +
        "(select scan_id from scan where provider = ? and ifnull(playlist_ref, '') = ?)",
    ).run(input.now, review.candidateId, scope.provider, scope.playlistRef ?? "");

    db.exec("commit");
    return rowId;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

/**
 * Reverse one refusal (D19). `rejected` lifts the tombstone and re-proposes the
 * row; `already_owned` and `duplicate` stop being skips and are handed back for
 * a single-candidate re-plan; `needs_review` returns the pair to the screen;
 * `already_handled` is a playlist fact and is inspect-only.
 */
export function undoSkip(db: LedgerDatabase, skipId: number, now: number): SkipUndo {
  const skip = getSkip(db, skipId);
  if (skip === undefined) throw new Error(`No scan skip ${skipId}`);

  const candidate: ScanCandidate = {
    candidateId: skip.candidateId,
    artist: skip.artist,
    title: skip.title,
    album: skip.album,
    isrc: skip.isrc,
  };

  if (skip.undoneAt !== null) return { skip, action: "already_undone", candidate };
  if (skip.reason === "already_handled") return { skip, action: "inspect_only", candidate };
  if (skip.reason === "needs_review") return { skip, action: "choose", candidate };

  db.exec("begin");
  try {
    if (skip.reason === "rejected") {
      const identity = recordingIdentity({ title: skip.title, artist: skip.artist, isrc: skip.isrc });
      liftTombstone(db, identity.contentKey);
      if (skip.rowId !== null) {
        // Clear the old match: the undo asks for a fresh proposal, and a
        // `proposed` row with a provider id is review-mode's "not approved yet"
        // (D17), not an unresolved row that a rescan may retry.
        db.prepare(
          "update rescue set state = 'proposed', provider_track_id = null where id = ? and state = 'rejected'",
        ).run(skip.rowId);
      }
    }
    db.prepare("update scan_skip set undone_at = ? where id = ? and undone_at is null").run(now, skipId);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }

  return { skip: { ...skip, undoneAt: now }, action: "replan", candidate };
}
