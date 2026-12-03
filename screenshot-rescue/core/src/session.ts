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
 *   3. `recapSession` — the arithmetic the recap screen renders, derived from
 *      the ledger rather than from this process's memory, so a resumed run
 *      accounts for the interrupted one:
 *
 *        written + skipped + blocked + unresolved === candidates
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
import { tombstoneFor } from "./tombstone.ts";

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
  readonly skips: readonly SessionSkip[];
  readonly accepted: readonly AcceptedMatch[];
  readonly review: readonly ReviewMatch[];
  readonly unresolved: readonly UnresolvedMatch[];
  /** Rows this plan approved for writing; empty in a review-only pass. */
  readonly approved: readonly number[];
}

export interface SessionOptions extends QueueOptions {
  readonly scope: QueueScope;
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

    if (
      existing !== undefined &&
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

    if (existing === undefined && options.owned?.has({
      artist: candidate.artist,
      title: candidate.title,
      isrc: identity.isrc,
    }) === true) {
      skips.push(skipOf(candidate, "already_owned", "your library snapshot says you already own this", null));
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

  return { scope, skips, accepted, review, unresolved, approved };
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
 * The recap, derived from the ledger. `skips` are this pass's refusals; only
 * the ones without a row add to the candidate count, so a rejection that has a
 * `rejected` row is counted once.
 */
export function recapSession(
  db: LedgerDatabase,
  scope: QueueScope,
  skips: readonly SessionSkip[] = [],
): Recap {
  const rows = listRescues(db, scope);
  const fresh = skips.filter((skip) => skip.rowId === null);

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
  return { report, reconcile: reconciled, refunded, recap: recapSession(db, plan.scope, plan.skips) };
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
    recap: recapSession(db, options.scope),
  };
}
