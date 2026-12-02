/**
 * Reconcile: turn a claim into a fact, and tell a removal from a lost write
 * (DESIGN_REVIEW_v2 §2 R3).
 *
 * Read-only toward the provider, by construction: this module is handed a
 * membership set somebody else read, and it never calls anything. It writes
 * only the local ledger, never a playlist.
 *
 * The classification is pure and exported on its own, so the matrix can be
 * tested without a database; `reconcile` is the thin apply step.
 *
 * `writing` is deliberately not classified. A row in that state is a crash
 * between the call and the commit, and deciding what happened to it belongs to
 * the queue and its attempt ids (SR-05), not here.
 */

import type { RescueRow, RescueState } from "./ledger.ts";
import { listRescues } from "./ledger.ts";
import type { LedgerDatabase } from "./schema.ts";

export type ReconcileOutcome =
  /** `written`, confirmed (now or earlier): the provider has the track. */
  | "confirmed"
  /** `removed_by_user`, and the track is present again: the user put it back. */
  | "restored"
  /** Confirmed earlier, absent now: the user deleted it. Never resurrect. */
  | "user_removed"
  /** Never verified and absent: the write probably never landed. Re-offer it. */
  | "retry"
  /** `removed_by_user` and still absent: terminal, and stays terminal. */
  | "kept_removed"
  /** Written too recently to read back honestly (contract 4); left alone. */
  | "too_recent"
  /** A claim with no provider track id: nothing to look up, so nothing is assumed. */
  | "unverifiable"
  /** Not a reconcile state (`proposed`, `approved`, `writing`, `failed`, `blocked`). */
  | "out_of_scope";

export interface ReconcileClassification {
  readonly rowId: number;
  readonly outcome: ReconcileOutcome;
  readonly previousState: RescueState;
  /** The state to write, or null when the row is left exactly as it is. */
  readonly nextState: RescueState | null;
  /** Whether `verified_at` becomes the reconcile instant (only when it was null). */
  readonly confirm: boolean;
}

export interface ReconcileSummary {
  /** Every row the pass looked at, so nothing in scope can leave unaccounted for. */
  readonly rowsInScope: number;
  readonly counts: Record<ReconcileOutcome, number>;
}

export interface ReconcileReport {
  readonly provider: string;
  readonly playlistRef: string | null;
  readonly outcomes: readonly ReconcileClassification[];
  readonly summary: ReconcileSummary;
}

export interface ReconcileInput {
  readonly provider: string;
  /** null (or omitted) means the provider's library, as in `findRescue`. */
  readonly playlistRef?: string | null;
  /** The provider track ids currently in that playlist, read by the caller. */
  readonly members: ReadonlySet<string>;
  readonly now: number;
  /**
   * When each row in this pass was written, if the caller knows. Apple
   * documents a propagation delay, so a read-back seconds after a write can be
   * stale and would manufacture drift. Rows listed here are skipped as
   * `too_recent` until they are older than `settleMs`.
   *
   * A caller that just wrote a batch must list it. The ledger has no write
   * timestamp of its own yet (SR-05 owns the write path and the charge), so
   * this is the one place the clock can come from without guessing.
   */
  readonly writeTimes?: ReadonlyMap<number, number>;
  /**
   * When the last write to this whole scope landed, if the caller knows. A
   * stale read-back can hide a track that is still there, which would turn
   * confirmed rows into false `user_removed` ones, so the pass is deferred
   * rather than classified when a write is too fresh.
   */
  readonly lastWriteAt?: number;
  /** Propagation window; defaults to ten minutes. `0` disables the guard. */
  readonly settleMs?: number;
}

/** Ten minutes: longer than Apple's documented lag, short enough to be useful. */
export const DEFAULT_SETTLE_MS = 10 * 60 * 1000;

/**
 * The states a write batch may take. `removed_by_user` is absent on purpose:
 * re-adding a deletion is worse than any duplicate (R3, contract 5).
 */
export function isRescueEligible(row: Pick<RescueRow, "state">): boolean {
  return row.state === "proposed" || row.state === "approved";
}

function emptyCounts(): Record<ReconcileOutcome, number> {
  return {
    confirmed: 0,
    restored: 0,
    user_removed: 0,
    retry: 0,
    kept_removed: 0,
    too_recent: 0,
    unverifiable: 0,
    out_of_scope: 0,
  };
}

function untouched(row: RescueRow, outcome: ReconcileOutcome): ReconcileClassification {
  return { rowId: row.id, outcome, previousState: row.state, nextState: null, confirm: false };
}

/**
 * The matrix, as a function of one row and one membership fact.
 *
 * `verified_at` is the trust boundary: a `written` row without it is a claim,
 * so its absence is "the write probably never landed" (retry), never "the user
 * deleted it" (which would drop the track forever).
 */
export function classifyDrift(
  row: RescueRow,
  present: boolean,
  options: {
    readonly now: number;
    readonly writtenAt?: number;
    readonly settleMs?: number;
    /** A pass-level deferral: some write to this scope is still propagating. */
    readonly deferred?: boolean;
  },
): ReconcileClassification {
  if (row.state !== "written" && row.state !== "removed_by_user") {
    return untouched(row, "out_of_scope");
  }

  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const tooSoon =
    options.deferred === true ||
    (options.writtenAt !== undefined && options.now - options.writtenAt < settleMs);
  if (settleMs > 0 && tooSoon) return untouched(row, "too_recent");

  // No id, no lookup. Reporting it is the honest option; guessing is how a
  // ledger invents a fact (contract 1).
  if (row.providerTrackId === null || row.providerTrackId === "") {
    return untouched(row, "unverifiable");
  }

  const verified = row.verifiedAt !== null;

  if (row.state === "written") {
    if (present) {
      // A confirmed row keeps its original confirmation time: that is evidence.
      return verified
        ? untouched(row, "confirmed")
        : { rowId: row.id, outcome: "confirmed", previousState: row.state, nextState: "written", confirm: true };
    }
    return verified
      ? { rowId: row.id, outcome: "user_removed", previousState: row.state, nextState: "removed_by_user", confirm: false }
      : { rowId: row.id, outcome: "retry", previousState: row.state, nextState: "proposed", confirm: false };
  }

  // removed_by_user: still absent means still removed — never silently re-offered.
  if (!present) return untouched(row, "kept_removed");

  // Present again means the user put it back themselves; confirm it, do not
  // write it a second time.
  return {
    rowId: row.id,
    outcome: "restored",
    previousState: row.state,
    nextState: "written",
    confirm: !verified,
  };
}

function summarise(outcomes: readonly ReconcileClassification[]): ReconcileSummary {
  const counts = emptyCounts();
  for (const classification of outcomes) counts[classification.outcome] += 1;
  return { rowsInScope: outcomes.length, counts };
}

/**
 * Read one `(provider, playlist)` scope, classify every row in it and apply the
 * state changes. Read-only toward the provider; writes the ledger in one
 * transaction so a crash mid-pass cannot leave half a verdict.
 */
export function reconcile(db: LedgerDatabase, input: ReconcileInput): ReconcileReport {
  const rows = listRescues(db, { provider: input.provider, playlistRef: input.playlistRef ?? null });

  const settleMs = input.settleMs ?? DEFAULT_SETTLE_MS;
  const deferred =
    settleMs > 0 && input.lastWriteAt !== undefined && input.now - input.lastWriteAt < settleMs;

  const outcomes = rows.map((row) =>
    classifyDrift(row, input.members.has(row.providerTrackId ?? ""), {
      now: input.now,
      writtenAt: input.writeTimes?.get(row.id),
      settleMs,
      deferred,
    }),
  );

  const setState = db.prepare("update rescue set state = ? where id = ?");
  const setStateAndConfirm = db.prepare(
    "update rescue set state = ?, verified_at = coalesce(verified_at, ?) where id = ?",
  );

  db.exec("begin");
  try {
    for (const classification of outcomes) {
      if (classification.nextState === null) continue;
      if (classification.confirm) {
        setStateAndConfirm.run(classification.nextState, input.now, classification.rowId);
      } else {
        setState.run(classification.nextState, classification.rowId);
      }
    }
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }

  return {
    provider: input.provider,
    playlistRef: input.playlistRef ?? null,
    outcomes,
    summary: summarise(outcomes),
  };
}
