/**
 * Negative memory (DESIGN_REVIEW_v2 §4, R7; test §5.11).
 *
 * "I already said no" is a fact the ledger has to keep, or every rescan asks
 * the same question again. It is keyed by the recording's content key — never
 * by an OCR string, never by a provider id — and it expires, because a
 * rejection is about the catalogue the user saw, not about the song forever.
 *
 * Two rules:
 *   - rejecting also stops an existing row from being written: a tombstone
 *     alone would leave a `proposed` row eligible, and the next resume would
 *     quietly add the track the user refused;
 *   - a lift is a delete. Every other row in this schema is append-only, but a
 *     tombstone is a suppress flag, and the UI's undo has to remove it. The
 *     rescue row it rejected stays.
 */

import { contentKey as buildContentKey } from "./normalise.ts";
import type { LedgerDatabase } from "./schema.ts";

export type TombstoneReason = "rejected" | "already_owned" | "wrong_version";

export interface Tombstone {
  readonly contentKey: string;
  readonly reason: TombstoneReason;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** Long enough to be remembered, short enough to not be permanent. */
export const DEFAULT_TOMBSTONE_MS = 30 * 24 * 60 * 60 * 1000;

const COLUMNS = "content_key, reason, created_at, expires_at";

function toTombstone(raw: unknown): Tombstone {
  const row = raw as Record<string, unknown>;
  return {
    contentKey: String(row.content_key),
    reason: String(row.reason) as TombstoneReason,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
  };
}

export interface RejectInput {
  readonly artist: string;
  readonly title: string;
  readonly now: number;
  readonly reason?: TombstoneReason;
  readonly expiresAt?: number;
  /** Scope the row change; omit to reject the recording everywhere. */
  readonly provider?: string;
  readonly playlistRef?: string | null;
}

/**
 * Remember a rejection and take any live row out of the write queue.
 *
 * Only `proposed`, `approved` and `failed` rows are moved to `rejected`: a
 * `writing` row has an attempt in flight (SR-05 owns that crash window), and a
 * `written` row is a fact — rejecting it would be the UI pretending something
 * it already added did not happen.
 */
export function rejectRescue(db: LedgerDatabase, input: RejectInput): Tombstone {
  const key = buildContentKey(input.title, input.artist);
  const createdAt = input.now;
  const expiresAt = input.expiresAt ?? input.now + DEFAULT_TOMBSTONE_MS;
  const reason = input.reason ?? "rejected";

  db.exec("begin");
  try {
    db.prepare(
      "insert into tombstone (content_key, reason, created_at, expires_at) values (?, ?, ?, ?) " +
        "on conflict (content_key) do update set reason = excluded.reason, " +
        "created_at = excluded.created_at, expires_at = excluded.expires_at",
    ).run(key, reason, createdAt, expiresAt);

    const scope = input.provider === undefined ? "" : " and provider = ?";
    const params: Array<string | number> =
      input.provider === undefined
        ? [key]
        : [key, input.provider, input.playlistRef ?? ""];
    db.prepare(
      "update rescue set state = 'rejected' where content_key = ?" +
        scope +
        (input.provider === undefined ? "" : " and ifnull(playlist_ref, '') = ?") +
        " and state in ('proposed', 'approved', 'failed')",
    ).run(...params);

    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }

  return { contentKey: key, reason, createdAt, expiresAt };
}

/** The tombstone that still applies at `now`, or undefined. */
export function tombstoneFor(
  db: LedgerDatabase,
  contentKey: string,
  now: number,
): Tombstone | undefined {
  const raw = db
    .prepare(`select ${COLUMNS} from tombstone where content_key = ? and expires_at > ?`)
    .get(contentKey, now);
  return raw === undefined ? undefined : toTombstone(raw);
}

/** Every tombstone still in force, oldest first — the recap's "you said no" list. */
export function activeTombstones(db: LedgerDatabase, now: number): Tombstone[] {
  return db
    .prepare(`select ${COLUMNS} from tombstone where expires_at > ? order by created_at, content_key`)
    .all(now)
    .map(toTombstone);
}

/** Undo a rejection. True when a tombstone was actually removed. */
export function liftTombstone(db: LedgerDatabase, contentKey: string): boolean {
  const result = db.prepare("delete from tombstone where content_key = ?").run(contentKey);
  return Number(result.changes) > 0;
}
