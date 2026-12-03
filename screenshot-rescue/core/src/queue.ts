/**
 * The rescue queue: durable attempts, typed failures, and a quota that survives
 * a crash (DESIGN_REVIEW_v2 §2 R8/R9/R10).
 *
 * The one ordering that matters: the attempt row commits **before** the
 * provider call. That single fact turns "a process died somewhere in here" from
 * a duplicate into a question the next launch can answer from membership:
 * present → confirmed, absent → retry.
 *
 * Nothing here knows about Apple Music, Deezer or a clock. The provider is an
 * interface, the clock and attempt id are injected (core has neither), and the
 * ledger is any `LedgerDatabase`. Serial on purpose — the safety comes from the
 * persisted attempt, not from concurrency, and R8's cost problem can be fixed
 * later without changing this contract.
 */

import type { LedgerErrorKind, RescueRow, RescueState } from "./ledger.ts";
import { getRescue, listRescues } from "./ledger.ts";
import { chargeAttempt, refundRescue } from "./quota.ts";
import type { ReconcileInput, ReconcileOutcome, ReconcileReport } from "./reconcile.ts";
import { isRescueEligible, reconcile } from "./reconcile.ts";
import type { LedgerDatabase } from "./schema.ts";

export type AttemptStatus = "in_flight" | "confirmed" | "failed";

export interface AttemptRow {
  readonly attemptId: string;
  readonly rescueId: number;
  readonly status: AttemptStatus;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly error: string | null;
  readonly errorKind: LedgerErrorKind | null;
}

/** Injected, because core has no clock and no crypto. */
export interface QueueOptions {
  readonly now: () => number;
  readonly newAttemptId: () => string;
  /** Bounded retries for `transient`; a `rate_limited` attempt never counts. */
  readonly maxTransientAttempts?: number;
}

export const DEFAULT_MAX_TRANSIENT_ATTEMPTS = 3;

export interface WriteRequest {
  readonly attemptId: string;
  readonly rescueId: number;
  readonly provider: string;
  readonly playlistRef: string | null;
  readonly providerTrackId: string | null;
  readonly isrc: string | null;
  readonly artist: string | null;
  readonly title: string | null;
  readonly album: string | null;
  readonly durationMs: number | null;
}

/** A typed outcome from the provider (contract 8). Only the first two retry. */
export type ProviderWriteResult =
  | { readonly ok: true; readonly providerTrackId: string }
  | { readonly ok: false; readonly kind: LedgerErrorKind; readonly message: string };

/**
 * What the provider currently has. The caller reads it; nothing here writes to
 * a provider except through `addToPlaylist`.
 *
 * `trackIdForIsrc` exists because a lost response leaves us holding an ISRC and
 * no provider id. The adapter owns the mapping; guessing it here would be the
 * ledger inventing a fact.
 */
export interface Membership {
  has(providerTrackId: string): boolean;
  trackIdForIsrc(isrc: string): string | null;
}

export interface RescueProvider {
  addToPlaylist(request: WriteRequest): Promise<ProviderWriteResult>;
  membership(scope: { readonly provider: string; readonly playlistRef: string | null }): Promise<Membership>;
}

export interface QueueScope {
  readonly provider: string;
  readonly playlistRef?: string | null;
}

/**
 * An optional narrowing of the pass. The scan session approves specific rows
 * (the ones the matcher was sure about) and must not attempt the rest — a
 * `proposed` row for an unresolved or ambiguous candidate is not writable, even
 * though `isRescueEligible` admits it (SR-05's re-offer path). Omitted means
 * every eligible row, which is what a relaunch wants.
 */
export interface QueueSelection {
  readonly onlyIds?: ReadonlySet<number>;
}

export type WriteOutcome =
  | { readonly kind: "skipped"; readonly state: RescueState }
  | { readonly kind: "written"; readonly attempt: AttemptRow; readonly row: RescueRow }
  | { readonly kind: "retry"; readonly attempt: AttemptRow }
  | { readonly kind: "blocked"; readonly attempt: AttemptRow }
  | { readonly kind: "failed"; readonly attempt: AttemptRow }
  | { readonly kind: "rematched"; readonly attempt: AttemptRow };

export interface QueueReport {
  readonly attempted: number;
  readonly written: number;
  readonly retried: number;
  readonly blocked: number;
  readonly failed: number;
  readonly rematched: number;
  readonly skipped: number;
  /** `auth_expired` stops the batch; the caller prompts a reconnect. */
  readonly pausedForAuth: boolean;
}

export interface RecoveryReport {
  readonly inFlight: number;
  readonly confirmed: number;
  readonly returnedToQueue: number;
  /** Interrupted with nothing to ask membership about; surfaced, never retried. */
  readonly blocked: number;
}

const ATTEMPT_COLUMNS = "attempt_id, rescue_id, status, started_at, finished_at, error, error_kind";

function toAttempt(raw: unknown): AttemptRow {
  const row = raw as Record<string, unknown>;
  const finishedAt = row.finished_at;
  const errorKind = row.error_kind;
  return {
    attemptId: String(row.attempt_id),
    rescueId: Number(row.rescue_id),
    status: String(row.status) as AttemptStatus,
    startedAt: Number(row.started_at),
    finishedAt: finishedAt === null || finishedAt === undefined ? null : Number(finishedAt),
    error: typeof row.error === "string" ? row.error : null,
    errorKind: typeof errorKind === "string" ? (errorKind as LedgerErrorKind) : null,
  };
}

export function getAttempt(db: LedgerDatabase, attemptId: string): AttemptRow | undefined {
  const raw = db
    .prepare(`select ${ATTEMPT_COLUMNS} from rescue_attempt where attempt_id = ?`)
    .get(attemptId);
  return raw === undefined ? undefined : toAttempt(raw);
}

export function listAttempts(db: LedgerDatabase, rescueId: number): AttemptRow[] {
  return db
    .prepare(`select ${ATTEMPT_COLUMNS} from rescue_attempt where rescue_id = ? order by started_at, attempt_id`)
    .all(rescueId)
    .map(toAttempt);
}

/** Every unresolved crash window in one scope, with the row it belongs to. */
export function listInFlight(
  db: LedgerDatabase,
  scope: QueueScope,
): Array<{ attempt: AttemptRow; row: RescueRow }> {
  const rows = db
    .prepare(
      `select a.attempt_id, a.rescue_id, a.status, a.started_at, a.finished_at, a.error, a.error_kind
         from rescue_attempt a join rescue r on r.id = a.rescue_id
        where a.status = 'in_flight' and r.provider = ? and ifnull(r.playlist_ref, '') = ?
        order by a.started_at, a.attempt_id`,
    )
    .all(scope.provider, scope.playlistRef ?? "")
    .map(toAttempt);

  const pending: Array<{ attempt: AttemptRow; row: RescueRow }> = [];
  for (const attempt of rows) {
    const row = getRescue(db, attempt.rescueId);
    if (row !== undefined) pending.push({ attempt, row });
  }
  return pending;
}

/**
 * Persist the attempt, then call. Returns once the attempt row is durable.
 *
 * Refuses a row that is already written (contract 2: write-once per scope) and
 * a row that has an unresolved attempt (recover first, or two attempts race for
 * the same track). `written_at` is the latest enqueue: it is the timestamp
 * reconcile uses to decide a read-back is still too fresh to trust.
 */
export function beginAttempt(db: LedgerDatabase, rescueId: number, options: QueueOptions): AttemptRow {
  const row = getRescue(db, rescueId);
  if (row === undefined) throw new Error(`No rescue ${rescueId}`);
  if (row.state === "written" || row.state === "removed_by_user") {
    throw new Error(`Rescue ${rescueId} is already ${row.state}; refusing a second write`);
  }
  if (row.state === "writing") {
    throw new Error(`Rescue ${rescueId} has an in-flight attempt; recover it before writing again`);
  }

  const attemptId = options.newAttemptId();
  const now = options.now();

  db.exec("begin");
  try {
    db.prepare(
      "insert into rescue_attempt (attempt_id, rescue_id, status, started_at) values (?, ?, 'in_flight', ?)",
    ).run(attemptId, rescueId, now);
    db.prepare(
      "update rescue set state = 'writing', attempts = attempts + 1, written_at = ?, " +
        "last_error = null, error_kind = null where id = ?",
    ).run(now, rescueId);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }

  const attempt = getAttempt(db, attemptId);
  if (attempt === undefined) throw new Error("The ledger inserted an attempt it cannot read back");
  return attempt;
}

/**
 * Commit a confirmed write and its quota charge as one transaction. Idempotent:
 * confirming the same attempt twice changes nothing and charges nothing.
 */
export function confirmAttempt(
  db: LedgerDatabase,
  attemptId: string,
  providerTrackId: string,
  options: QueueOptions,
): AttemptRow {
  const attempt = getAttempt(db, attemptId);
  if (attempt === undefined) throw new Error(`No attempt ${attemptId}`);
  if (attempt.status === "confirmed") return attempt;
  if (attempt.status === "failed") {
    throw new Error(`Attempt ${attemptId} already failed; a new attempt is required`);
  }

  const now = options.now();
  db.exec("begin");
  try {
    db.prepare(
      "update rescue_attempt set status = 'confirmed', finished_at = ? where attempt_id = ? and status = 'in_flight'",
    ).run(now, attemptId);
    db.prepare(
      "update rescue set state = 'written', provider_track_id = ?, " +
        "verified_at = coalesce(verified_at, ?), last_error = null, error_kind = null where id = ?",
    ).run(providerTrackId, now, attempt.rescueId);
    // Same transaction as `verified_at`, keyed by this attempt (R10).
    chargeAttempt(db, attemptId, attempt.rescueId, now);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }

  const confirmed = getAttempt(db, attemptId);
  if (confirmed === undefined) throw new Error(`Attempt ${attemptId} vanished after confirmation`);
  return confirmed;
}

/**
 * Record a typed failure and put the row wherever that kind belongs (R9):
 *
 *   transient     → back in the queue, until the bounded retry count runs out
 *   rate_limited  → back in the queue and *not* counted as an attempt
 *   auth_expired  → blocked; the whole job pauses for a reconnect
 *   unavailable   → permanently failed; visible as "not in your store"
 *   not_found     → proposed again; the match, not the write, was stale
 */
export function failAttempt(
  db: LedgerDatabase,
  attemptId: string,
  kind: LedgerErrorKind,
  message: string,
  options: QueueOptions,
): AttemptRow {
  const attempt = getAttempt(db, attemptId);
  if (attempt === undefined) throw new Error(`No attempt ${attemptId}`);
  if (attempt.status === "failed") return attempt;
  if (attempt.status === "confirmed") {
    throw new Error(`Attempt ${attemptId} is already confirmed; a failure cannot overwrite a fact`);
  }

  const now = options.now();
  const maxTransient = options.maxTransientAttempts ?? DEFAULT_MAX_TRANSIENT_ATTEMPTS;
  const row = getRescue(db, attempt.rescueId);
  if (row === undefined) throw new Error(`No rescue ${attempt.rescueId} for attempt ${attemptId}`);

  let nextState: RescueState;
  let countThisAttempt = true;
  switch (kind) {
    case "rate_limited":
      nextState = "approved";
      countThisAttempt = false;
      break;
    case "transient":
      nextState = row.attempts >= maxTransient ? "failed" : "approved";
      break;
    case "auth_expired":
      nextState = "blocked";
      break;
    case "unavailable":
      nextState = "failed";
      break;
    case "not_found":
      nextState = "proposed";
      break;
  }

  db.exec("begin");
  try {
    db.prepare(
      "update rescue_attempt set status = 'failed', finished_at = ?, error = ?, error_kind = ? " +
        "where attempt_id = ? and status = 'in_flight'",
    ).run(now, message, kind, attemptId);
    db.prepare(
      countThisAttempt
        ? "update rescue set state = ?, last_error = ?, error_kind = ? where id = ?"
        : "update rescue set state = ?, last_error = ?, error_kind = ?, attempts = max(attempts - 1, 0) where id = ?",
    ).run(nextState, message, kind, attempt.rescueId);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }

  const failed = getAttempt(db, attemptId);
  if (failed === undefined) throw new Error(`Attempt ${attemptId} vanished after failure`);
  return failed;
}

/** One row: begin, call, confirm or classify. A thrown provider error leaves the
 * attempt `in_flight` on purpose — nobody knows whether the call landed, which
 * is exactly what the next launch's `recoverInFlight` resolves. */
export async function writeOne(
  db: LedgerDatabase,
  rescueId: number,
  provider: RescueProvider,
  options: QueueOptions,
): Promise<WriteOutcome> {
  const row = getRescue(db, rescueId);
  if (row === undefined) throw new Error(`No rescue ${rescueId}`);
  if (!isRescueEligible(row)) return { kind: "skipped", state: row.state };

  const attempt = beginAttempt(db, rescueId, options);
  const result = await provider.addToPlaylist({
    attemptId: attempt.attemptId,
    rescueId,
    provider: row.provider,
    playlistRef: row.playlistRef,
    providerTrackId: row.providerTrackId,
    isrc: row.isrc,
    artist: row.artist,
    title: row.title,
    album: row.album,
    durationMs: row.durationMs,
  });

  if (result.ok) {
    const confirmed = confirmAttempt(db, attempt.attemptId, result.providerTrackId, options);
    const written = getRescue(db, rescueId);
    if (written === undefined) throw new Error(`Rescue ${rescueId} vanished after confirmation`);
    return { kind: "written", attempt: confirmed, row: written };
  }

  const failed = failAttempt(db, attempt.attemptId, result.kind, result.message, options);
  switch (result.kind) {
    case "transient":
      return { kind: "retry", attempt: failed };
    case "rate_limited":
      return { kind: "retry", attempt: failed };
    case "auth_expired":
      return { kind: "blocked", attempt: failed };
    case "unavailable":
      return { kind: "failed", attempt: failed };
    case "not_found":
      return { kind: "rematched", attempt: failed };
  }
}

/**
 * A crash window with no identity to check: the provider may hold the track and
 * there is no id or ISRC to ask about. Retrying risks the duplicate contract 2
 * forbids; dropping it breaks contract 1. So the row is blocked with the reason
 * in `last_error` and no charge. No `error_kind` is set: none of the five kinds
 * is true here, and inventing a sixth would weaken the taxonomy.
 */
function blockUnidentifiedAttempt(db: LedgerDatabase, attempt: AttemptRow, now: number): void {
  const message =
    "Interrupted mid-write with no provider id or ISRC, so the app cannot prove whether the track " +
    "landed. Not retried automatically: that could add it twice.";

  db.exec("begin");
  try {
    db.prepare(
      "update rescue_attempt set status = 'failed', finished_at = ?, error = ?, error_kind = null " +
        "where attempt_id = ? and status = 'in_flight'",
    ).run(now, message, attempt.attemptId);
    db.prepare(
      "update rescue set state = 'blocked', last_error = ?, error_kind = null where id = ?",
    ).run(message, attempt.rescueId);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

/**
 * Resolve every crash window in one scope before a new batch starts.
 *
 * Presence is `provider_track_id` or, when the response was lost, the ISRC the
 * adapter can map to an id. A confirmation here charges once, like any other;
 * an absent track goes back to the queue having charged nothing; a window with
 * neither id nor ISRC is blocked, because it cannot be resolved either way.
 */
export async function recoverInFlight(
  db: LedgerDatabase,
  scope: QueueScope,
  provider: RescueProvider,
  options: QueueOptions,
): Promise<RecoveryReport> {
  const pending = listInFlight(db, scope);
  if (pending.length === 0) return { inFlight: 0, confirmed: 0, returnedToQueue: 0, blocked: 0 };

  const membership = await provider.membership({
    provider: scope.provider,
    playlistRef: scope.playlistRef ?? null,
  });

  let confirmed = 0;
  let returnedToQueue = 0;
  let blocked = 0;
  for (const { attempt, row } of pending) {
    const knownId =
      row.providerTrackId ?? (row.isrc === null ? null : membership.trackIdForIsrc(row.isrc));

    // Nothing to ask membership about: the write may have landed. A retry is a
    // possible duplicate, which contract 2 ranks worse than a visible block.
    if (knownId === null) {
      blockUnidentifiedAttempt(db, attempt, options.now());
      blocked += 1;
      continue;
    }

    if (membership.has(knownId)) {
      confirmAttempt(db, attempt.attemptId, knownId, options);
      confirmed += 1;
      continue;
    }
    failAttempt(
      db,
      attempt.attemptId,
      "transient",
      "interrupted before confirmation; the provider does not have the track",
      options,
    );
    returnedToQueue += 1;
  }

  return { inFlight: pending.length, confirmed, returnedToQueue, blocked };
}

/** The write clock reconcile needs, from the ledger rather than the caller. */
export function writeTimesFor(db: LedgerDatabase, scope: QueueScope): Map<number, number> {
  const rows = db
    .prepare(
      "select id, written_at from rescue where provider = ? and ifnull(playlist_ref, '') = ? " +
        "and written_at is not null",
    )
    .all(scope.provider, scope.playlistRef ?? "") as Array<{ id: number | bigint; written_at: number | bigint }>;

  const times = new Map<number, number>();
  for (const row of rows) times.set(Number(row.id), Number(row.written_at));
  return times;
}

/** The most recent write in one scope, or null when nothing was ever written. */
export function lastWriteAt(db: LedgerDatabase, scope: QueueScope): number | null {
  const row = db
    .prepare(
      "select max(written_at) as at from rescue where provider = ? and ifnull(playlist_ref, '') = ?",
    )
    .get(scope.provider, scope.playlistRef ?? "") as { at?: number | bigint | null } | undefined;
  const at = row?.at;
  return at === null || at === undefined ? null : Number(at);
}

/**
 * Reconcile, then refund every charge the verdict un-confirmed (R10).
 *
 * The state change is reconcile's own transaction, and each refund is
 * idempotent, so a crash between the two is repaired by running the pass again.
 * Callers use this instead of `reconcile` directly so the refund cannot be
 * forgotten.
 */
export function reconcileWithRefunds(
  db: LedgerDatabase,
  input: ReconcileInput,
): { report: ReconcileReport; refunded: number } {
  const report = reconcile(db, input);
  const refundReason: Partial<Record<ReconcileOutcome, string>> = {
    user_removed: "reconciled_away",
    retry: "unconfirmed",
  };

  let refunded = 0;
  for (const outcome of report.outcomes) {
    const reason = refundReason[outcome.outcome];
    if (reason === undefined) continue;
    if (refundRescue(db, outcome.rowId, reason, input.now)) refunded += 1;
  }
  return { report, refunded };
}

/**
 * Run the queue for one scope: recover first, then write what is eligible,
 * oldest row first. Stops on `auth_expired` — a batch that keeps calling a
 * provider that has revoked the token is a batch that burns quota.
 */
export async function runQueue(
  db: LedgerDatabase,
  scope: QueueScope,
  provider: RescueProvider,
  options: QueueOptions,
  selection: QueueSelection = {},
): Promise<QueueReport> {
  await recoverInFlight(db, scope, provider, options);

  const report = {
    attempted: 0,
    written: 0,
    retried: 0,
    blocked: 0,
    failed: 0,
    rematched: 0,
    skipped: 0,
    pausedForAuth: false,
  };

  const rows = listRescues(db, { provider: scope.provider, playlistRef: scope.playlistRef ?? null }).filter(
    (row) => selection.onlyIds === undefined || selection.onlyIds.has(row.id),
  );
  for (const row of rows) {
    if (!isRescueEligible(row)) {
      report.skipped += 1;
      continue;
    }

    report.attempted += 1;
    const outcome = await writeOne(db, row.id, provider, options);
    switch (outcome.kind) {
      case "written":
        report.written += 1;
        break;
      case "retry":
        report.retried += 1;
        break;
      case "blocked":
        report.blocked += 1;
        report.pausedForAuth = true;
        break;
      case "failed":
        report.failed += 1;
        break;
      case "rematched":
        report.rematched += 1;
        break;
      case "skipped":
        report.skipped += 1;
        break;
    }

    if (report.pausedForAuth) break;
  }

  return report;
}
