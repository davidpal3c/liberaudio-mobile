/**
 * The ledger, over any synchronous SQLite driver (DESIGN_REVIEW_v2 §4).
 *
 * Nothing here imports a driver: `createLedger` takes a `LedgerDatabase`, so
 * the app passes expo-sqlite's sync database and the tests pass Node's
 * built-in one (`sqlite.ts`). The DDL lives in `schema.ts` and is applied here
 * on open, so a caller cannot forget to migrate.
 *
 * Two rules from the review that this module must not soften:
 *   - identity is `ifnull(isrc, content_key)`, derived only by `recordingIdentity`;
 *   - `verified_at = null` on a `written` row is a claim, never a fact.
 */

import { AliasConflictError, type AliasKind, type AliasStore, type RecordingId } from "./aliases.ts";
import { recordingIdentity } from "./identity.ts";
import { migrateLedger, type LedgerDatabase, type MigrationReport } from "./schema.ts";

export type RescueState =
  | "proposed"
  | "approved"
  | "writing"
  | "written"
  | "failed"
  | "blocked"
  /** Confirmed written, later absent: the user deleted it. Terminal (R3). */
  | "removed_by_user"
  /**
   * The user said no to this match (R7). Never written, never resumed; the
   * tombstone that owns the refusal expires, and `planSession` revives the row
   * then. Parallel to `removed_by_user`: a decision, not a failure.
   */
  | "rejected"
  /**
   * Matched, but the top two were too close to choose for the user (R5). Never
   * approved, so no write path admits it; `planSession` re-derives the pair on
   * the next scan. Distinct from `rejected`, which is the user's answer.
   */
  | "needs_review";

export type LedgerErrorKind =
  | "transient"
  | "rate_limited"
  | "auth_expired"
  | "unavailable"
  | "not_found";

export interface RescueRow {
  readonly id: number;
  readonly contentKey: string;
  readonly isrc: string | null;
  readonly artist: string | null;
  readonly title: string | null;
  readonly album: string | null;
  readonly durationMs: number | null;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly timesSeen: number;
  readonly provider: string;
  readonly providerTrackId: string | null;
  readonly playlistRef: string | null;
  readonly state: RescueState;
  /** null = the write is a claim; a timestamp = the provider confirmed it (R3). */
  readonly verifiedAt: number | null;
  /** When the current write was enqueued; null until an attempt begins (SR-05). */
  readonly writtenAt: number | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly errorKind: LedgerErrorKind | null;
  readonly quotaCharged: number;
}

export interface NewRescue {
  readonly artist: string;
  readonly title: string;
  readonly isrc?: string | null;
  readonly album?: string | null;
  readonly durationMs?: number | null;
  readonly provider: string;
  readonly providerTrackId?: string | null;
  /** null means the provider's library, not a named playlist. */
  readonly playlistRef?: string | null;
  readonly state?: RescueState;
  readonly firstSeenAt: number;
  readonly lastSeenAt?: number;
  readonly timesSeen?: number;
  readonly verifiedAt?: number | null;
  readonly writtenAt?: number | null;
  readonly attempts?: number;
  readonly lastError?: string | null;
  readonly errorKind?: LedgerErrorKind | null;
  readonly quotaCharged?: number;
}

/** What identifies one row: the recording, the provider, the playlist. */
export interface RescueLookup {
  readonly artist: string;
  readonly title: string;
  readonly isrc?: string | null;
  readonly provider: string;
  readonly playlistRef?: string | null;
}

export interface Ledger {
  readonly db: LedgerDatabase;
  readonly aliases: AliasStore;
  readonly schemaVersion: number;
  insertRescue(input: NewRescue): RescueRow;
  getRescue(id: RecordingId): RescueRow | undefined;
  findRescue(lookup: RescueLookup): RescueRow | undefined;
  listRescues(scope: { readonly provider: string; readonly playlistRef?: string | null }): RescueRow[];
  migrate(): MigrationReport;
  close(): void;
}

const RESCUE_COLUMNS = `
  id, content_key, isrc, artist, title, album, duration_ms,
  first_seen_at, last_seen_at, times_seen,
  provider, provider_track_id, playlist_ref,
  state, verified_at, written_at, attempts, last_error, error_kind, quota_charged
`;

/**
 * The SQL twin of `recordingIdentity().key`. It appears once, here, and the
 * unique index in `schema.ts` evaluates the same expression; `ledger.test.ts`
 * proves the two agree so the rule cannot fork silently.
 */
const IDENTITY_PREDICATE = "ifnull(isrc, content_key) = ?";

function id(value: number | bigint): number {
  const numeric = typeof value === "bigint" ? Number(value) : value;
  if (!Number.isSafeInteger(numeric)) throw new Error(`Unusable row id: ${String(value)}`);
  return numeric;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : value === null || value === undefined ? null : Number(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function toRescueRow(raw: unknown): RescueRow {
  const row = raw as Record<string, unknown>;
  return {
    id: id(row.id as number | bigint),
    contentKey: String(row.content_key),
    isrc: nullableString(row.isrc),
    artist: nullableString(row.artist),
    title: nullableString(row.title),
    album: nullableString(row.album),
    durationMs: nullableNumber(row.duration_ms),
    firstSeenAt: Number(row.first_seen_at),
    lastSeenAt: Number(row.last_seen_at),
    timesSeen: Number(row.times_seen),
    provider: String(row.provider),
    providerTrackId: nullableString(row.provider_track_id),
    playlistRef: nullableString(row.playlist_ref),
    state: String(row.state) as RescueState,
    verifiedAt: nullableNumber(row.verified_at),
    writtenAt: nullableNumber(row.written_at),
    attempts: Number(row.attempts),
    lastError: nullableString(row.last_error),
    errorKind: nullableString(row.error_kind) as LedgerErrorKind | null,
    quotaCharged: Number(row.quota_charged),
  };
}

const INSERT_RESCUE = `
  insert into rescue (
    content_key, isrc, artist, title, album, duration_ms,
    first_seen_at, last_seen_at, times_seen,
    provider, provider_track_id, playlist_ref,
    state, verified_at, written_at, attempts, last_error, error_kind, quota_charged
  ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

/**
 * Insert one row. The unique index is the dedupe: a second row with the same
 * identity, provider and playlist throws rather than overwriting, because
 * silently replacing a row is how a ledger forgets that it already wrote.
 */
export function insertRescue(db: LedgerDatabase, input: NewRescue): RescueRow {
  const identity = recordingIdentity({
    title: input.title,
    artist: input.artist,
    isrc: input.isrc ?? null,
  });

  const result = db
    .prepare(INSERT_RESCUE)
    .run(
      identity.contentKey,
      identity.isrc,
      input.artist,
      input.title,
      input.album ?? null,
      input.durationMs ?? null,
      input.firstSeenAt,
      input.lastSeenAt ?? input.firstSeenAt,
      input.timesSeen ?? 1,
      input.provider,
      input.providerTrackId ?? null,
      input.playlistRef ?? null,
      input.state ?? "proposed",
      input.verifiedAt ?? null,
      input.writtenAt ?? null,
      input.attempts ?? 0,
      input.lastError ?? null,
      input.errorKind ?? null,
      input.quotaCharged ?? 0,
    );

  const row = getRescue(db, id(result.lastInsertRowid));
  if (row === undefined) throw new Error("The ledger inserted a row it cannot read back");
  return row;
}

/**
 * Every row in one `(provider, playlist)` scope, oldest first. Reconcile needs
 * the whole scope; deriving the row shape in a second place would let the SQL
 * mapping fork.
 */
export function listRescues(
  db: LedgerDatabase,
  scope: { readonly provider: string; readonly playlistRef?: string | null },
): RescueRow[] {
  return db
    .prepare(
      `select ${RESCUE_COLUMNS} from rescue
        where provider = ? and ifnull(playlist_ref, '') = ?
        order by id`,
    )
    .all(scope.provider, scope.playlistRef ?? "")
    .map(toRescueRow);
}

export function getRescue(db: LedgerDatabase, rescueId: RecordingId): RescueRow | undefined {
  const raw = db
    .prepare(`select ${RESCUE_COLUMNS} from rescue where id = ?`)
    .get(rescueId);
  return raw === undefined ? undefined : toRescueRow(raw);
}

/**
 * Look a row up by the same three-part key as the unique index — including
 * `ifnull(playlist_ref, '')`, so "library" and `'library'` are not two rows.
 */
export function findRescue(db: LedgerDatabase, lookup: RescueLookup): RescueRow | undefined {
  const identity = recordingIdentity({
    title: lookup.title,
    artist: lookup.artist,
    isrc: lookup.isrc ?? null,
  });

  const raw = db
    .prepare(
      `select ${RESCUE_COLUMNS} from rescue
        where ${IDENTITY_PREDICATE} and provider = ? and ifnull(playlist_ref, '') = ?`,
    )
    .get(identity.key, lookup.provider, lookup.playlistRef ?? "");

  return raw === undefined ? undefined : toRescueRow(raw);
}

/**
 * `AliasStore` over `rescue_alias`. Same semantics as the in-memory store in
 * `aliases.ts`: idempotent for the same recording, `AliasConflictError` when an
 * alias would be reassigned. Identity is promoted, never replaced (R1).
 */
export function createSqliteAliasStore(db: LedgerDatabase): AliasStore {
  const select = db.prepare("select rescue_id from rescue_alias where kind = ? and value = ?");
  const insert = db.prepare("insert into rescue_alias (rescue_id, kind, value) values (?, ?, ?)");

  const get = (kind: AliasKind, value: string): RecordingId | undefined => {
    const raw = select.get(kind, value) as { rescue_id?: unknown } | undefined;
    if (raw === undefined || raw.rescue_id === undefined) return undefined;
    return id(raw.rescue_id as number | bigint);
  };

  const put = (kind: AliasKind, value: string, rescueId: RecordingId): void => {
    const existing = get(kind, value);
    if (existing === rescueId) return;
    if (existing !== undefined) throw new AliasConflictError(kind, value, existing, rescueId);
    insert.run(rescueId, kind, value);
  };

  return { put, get };
}

/**
 * Open the ledger through a driver: migrate if needed (refusing an unknown
 * version), then hand back the row helpers and the alias store.
 */
export function createLedger(db: LedgerDatabase): Ledger {
  const report = migrateLedger(db);
  return {
    db,
    aliases: createSqliteAliasStore(db),
    schemaVersion: report.to,
    insertRescue: (input) => insertRescue(db, input),
    getRescue: (rescueId) => getRescue(db, rescueId),
    findRescue: (lookup) => findRescue(db, lookup),
    listRescues: (scope) => listRescues(db, scope),
    migrate: () => migrateLedger(db),
    close: () => db.close(),
  };
}
