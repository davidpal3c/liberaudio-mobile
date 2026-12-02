/**
 * Quota, charged on confirmed writes only and keyed by attempt id
 * (DESIGN_REVIEW_v2 §2 R10).
 *
 * Three rules, and the schema enforces two of them:
 *   - a charge is a row keyed by `attempt_id`, so charging the same attempt
 *     twice is a no-op rather than a second decrement;
 *   - at most one live charge per rescue (the partial unique index), so a
 *     retry after a crash cannot cost two rescues;
 *   - a refund is a timestamp, never a delete, so the history stays auditable.
 *
 * `chargeAttempt` is called inside the transaction that sets `verified_at`.
 * Anything else drifts under crashes.
 */

import type { LedgerDatabase } from "./schema.ts";

export interface QuotaCharge {
  readonly attemptId: string;
  readonly rescueId: number;
  readonly chargedAt: number;
  readonly refundedAt: number | null;
  readonly refundReason: string | null;
}

const CHARGE_COLUMNS = "attempt_id, rescue_id, charged_at, refunded_at, refund_reason";

function toCharge(raw: unknown): QuotaCharge {
  const row = raw as Record<string, unknown>;
  const refundedAt = row.refunded_at;
  return {
    attemptId: String(row.attempt_id),
    rescueId: Number(row.rescue_id),
    chargedAt: Number(row.charged_at),
    refundedAt: refundedAt === null || refundedAt === undefined ? null : Number(refundedAt),
    refundReason: typeof row.refund_reason === "string" ? row.refund_reason : null,
  };
}

/** Live charges in the ledger: what the paywall counts. */
export function quotaUsed(db: LedgerDatabase): number {
  const row = db.prepare("select count(*) as n from quota_ledger where refunded_at is null").get() as {
    n: number | bigint;
  };
  return Number(row.n);
}

/** The one live charge a rescue may hold, if any. */
export function liveChargeFor(db: LedgerDatabase, rescueId: number): QuotaCharge | undefined {
  const raw = db
    .prepare(`select ${CHARGE_COLUMNS} from quota_ledger where rescue_id = ? and refunded_at is null`)
    .get(rescueId);
  return raw === undefined ? undefined : toCharge(raw);
}

/** Every charge a rescue has ever held, refunded ones included. */
export function chargesFor(db: LedgerDatabase, rescueId: number): QuotaCharge[] {
  return db
    .prepare(`select ${CHARGE_COLUMNS} from quota_ledger where rescue_id = ? order by charged_at, attempt_id`)
    .all(rescueId)
    .map(toCharge);
}

/**
 * Charge one confirmed attempt. Returns whether a new charge was recorded.
 *
 * `false` is not an error: it means this attempt was already charged exactly
 * once, or the rescue already holds a live charge. Both are the idempotency
 * R10 asks for. Must run inside the confirming transaction.
 */
export function chargeAttempt(
  db: LedgerDatabase,
  attemptId: string,
  rescueId: number,
  now: number,
): boolean {
  if (liveChargeFor(db, rescueId) !== undefined) return false;

  const result = db
    .prepare(
      "insert into quota_ledger (attempt_id, rescue_id, charged_at) values (?, ?, ?) " +
        "on conflict (attempt_id) do nothing",
    )
    .run(attemptId, rescueId, now);

  if (Number(result.changes) === 0) return false;
  db.prepare("update rescue set quota_charged = 1 where id = ?").run(rescueId);
  return true;
}

/** Refund one attempt's charge. Idempotent; a second refund changes nothing. */
export function refundAttempt(
  db: LedgerDatabase,
  attemptId: string,
  reason: string,
  now: number,
): boolean {
  const result = db
    .prepare(
      "update quota_ledger set refunded_at = ?, refund_reason = ? " +
        "where attempt_id = ? and refunded_at is null",
    )
    .run(now, reason, attemptId);

  if (Number(result.changes) === 0) return false;

  const row = db.prepare("select rescue_id from quota_ledger where attempt_id = ?").get(attemptId) as
    | { rescue_id: number }
    | undefined;
  if (row !== undefined) db.prepare("update rescue set quota_charged = 0 where id = ?").run(row.rescue_id);
  return true;
}

/** Refund whatever live charge a rescue holds. False when it holds none. */
export function refundRescue(
  db: LedgerDatabase,
  rescueId: number,
  reason: string,
  now: number,
): boolean {
  const charge = liveChargeFor(db, rescueId);
  if (charge === undefined) return false;
  return refundAttempt(db, charge.attemptId, reason, now);
}
