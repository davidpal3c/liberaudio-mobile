/**
 * The ledger schema and its migrations (DESIGN_REVIEW_v2 §4).
 *
 * This module is the single source of the DDL. It has no driver in it: the
 * app runs these statements through expo-sqlite, the tests and Node tooling
 * run them through `node:sqlite` (see `sqlite.ts`). Do not copy the SQL.
 *
 * Versioning uses SQLite's own `pragma user_version`, so a migration does not
 * need a table of its own and cannot drift from the file it is stored in.
 */

/** A value a statement may bind. Kept narrow so it matches `node:sqlite`. */
export type LedgerValue = string | number | bigint | null | Uint8Array;

export interface LedgerRunResult {
  readonly changes: number | bigint;
  readonly lastInsertRowid: number | bigint;
}

export interface LedgerStatement {
  run(...params: LedgerValue[]): LedgerRunResult;
  get(...params: LedgerValue[]): unknown;
  all(...params: LedgerValue[]): unknown[];
}

/**
 * The minimum a driver must provide. `node:sqlite`'s `DatabaseSync` and
 * expo-sqlite's `SQLiteDatabase` (sync API) both satisfy this shape.
 */
export interface LedgerDatabase {
  exec(sql: string): void;
  prepare(sql: string): LedgerStatement;
  close(): void;
}

/**
 * Refusing is the whole point: an unknown version may contain columns this
 * build does not understand, and "helpfully" writing to it is how a ledger
 * loses a user's history. The message names both numbers so it can be acted on.
 */
export class UnsupportedSchemaVersionError extends Error {
  readonly found: number;
  readonly supported: number;

  constructor(found: number, supported: number) {
    const foundText = Number.isInteger(found) ? String(found) : "unreadable";
    super(
      `Ledger schema version ${foundText} is not supported by this build ` +
        `(it supports version ${supported}). Refusing to open the database rather than risk silent data loss.`,
    );
    this.name = "UnsupportedSchemaVersionError";
    this.found = found;
    this.supported = supported;
  }
}

export interface LedgerMigration {
  readonly version: number;
  readonly sql: string;
}

const MIGRATION_1 = `
-- One row per (recording x provider x playlist). The single source of truth.
create table rescue (
  id              integer primary key,
  content_key     text not null,          -- contentKey(artist, title)
  isrc            text,                   -- the only identity that survives a provider change
  artist          text, title text, album text, duration_ms integer,
  first_seen_at   integer not null,
  last_seen_at    integer not null,
  times_seen      integer not null default 1,
  provider        text not null,          -- apple_music | deezer | spotify_manual
  provider_track_id text,
  playlist_ref    text,
  state           text not null,          -- proposed|approved|writing|written|failed|blocked
  verified_at     integer,                -- null = claim, set = fact  (R3)
  attempts        integer not null default 0,
  last_error      text,
  error_kind      text,                   -- transient|rate_limited|auth_expired|unavailable|not_found
  quota_charged   integer not null default 0
);
create unique index rescue_identity
  on rescue (ifnull(isrc, content_key), provider, ifnull(playlist_ref, ''));
create index rescue_seen on rescue (content_key);

-- Extra ways to recognise the same recording: ISRC, provider ids, title variants.
create table rescue_alias (
  rescue_id integer not null references rescue(id),
  kind      text not null,                -- isrc | provider_id | title_variant | ocr_fingerprint
  value     text not null,
  primary key (kind, value)
);

-- Per-asset progress. Survives force-quit; replaces "last scanned timestamp".
create table scan_asset (
  asset_ref    text primary key,
  platform     text not null,
  captured_at  integer,
  fingerprint  text,                      -- hash(normalized text + block layout)
  ocr_text     text,
  scan_id      text,
  processed_at integer
);

-- Negative memory (R7).
create table tombstone (
  content_key text primary key,
  reason      text not null,              -- rejected | already_owned | wrong_version
  created_at  integer not null,
  expires_at  integer not null
);
`;

/** Append a new entry; never edit one that has shipped. */
const MIGRATION_2 = `
-- The write path (SR-05, R8/R10). Migration 1 is never edited: a shipped
-- statement is history, and a ledger that rewrites history is not a ledger.

-- When the write was enqueued, so reconcile has a clock it does not have to be
-- handed by a caller who may have forgotten. Re-stamped on every new attempt
-- (the latest write is the one still propagating); a confirm never moves it.
alter table rescue add column written_at integer;

-- SR-04's ladder evidence, as JSON text. Kept on the row because it is only
-- ever read with the row (the recap renders it), never queried across rows.
alter table rescue add column match_attempts text;
alter table rescue add column match_eliminated text;

-- One row per provider call, written before the call (R8). An in_flight row at
-- launch is the crash window, and recoverInFlight resolves it from membership.
create table rescue_attempt (
  attempt_id  text primary key,           -- caller-supplied UUID; core has no crypto
  rescue_id   integer not null references rescue(id),
  status      text not null,              -- in_flight | confirmed | failed
  started_at  integer not null,
  finished_at integer,
  error       text,
  error_kind  text
);
create index rescue_attempt_open on rescue_attempt (rescue_id, started_at);

-- Quota charges keyed by attempt id (R10). A charge is a row, and a refund sets
-- a timestamp: nothing is deleted, so "was I charged twice?" stays answerable.
create table quota_ledger (
  attempt_id    text primary key,
  rescue_id     integer not null references rescue(id),
  charged_at    integer not null,
  refunded_at   integer,
  refund_reason text
);
-- At most one live charge per rescue; a refunded row no longer occupies it.
create unique index quota_live on quota_ledger (rescue_id) where refunded_at is null;
`;

/**
 * Durable skips (SR-13, D19). A plan's refusals are rows, not the caller's
 * memory. `scan` takes a row even when nothing was refused, so a clean scan
 * recaps as zero rather than inheriting the last scan that skipped something.
 */
const MIGRATION_3 = `
create table scan (
  scan_id      text primary key,
  provider     text not null,
  playlist_ref text,
  started_at   integer not null
);
create index scan_scope on scan (provider, ifnull(playlist_ref, ''), started_at);

-- One row per refused candidate in a scan. row_id is set when the refusal
-- is accounted by a rescue row (already handled / rejected / needs review).
-- undone_at closes the skip without deleting it: the audit trail stays.
create table scan_skip (
  id           integer primary key,
  scan_id      text not null references scan(scan_id),
  candidate_id text not null,
  artist       text not null,
  title        text not null,
  album        text,
  isrc         text,
  reason       text not null,             -- duplicate|already_handled|already_owned|rejected|needs_review
  detail       text not null,
  row_id       integer references rescue(id),
  created_at   integer not null,
  undone_at    integer,
  unique (scan_id, candidate_id)
);
create index scan_skip_scan on scan_skip (scan_id, id);
`;

/** Append a new entry; never edit one that has shipped. */
export const LEDGER_MIGRATIONS: readonly LedgerMigration[] = [
  { version: 1, sql: MIGRATION_1 },
  { version: 2, sql: MIGRATION_2 },
  { version: 3, sql: MIGRATION_3 },
];

export const LEDGER_SCHEMA_VERSION = LEDGER_MIGRATIONS.reduce(
  (highest, migration) => Math.max(highest, migration.version),
  0,
);

/** The whole DDL, in order. For a fresh database or for tooling that diffs it. */
export function ledgerSchemaSql(): string {
  return LEDGER_MIGRATIONS.map((migration) => migration.sql.trim()).join("\n\n");
}

export function readSchemaVersion(db: LedgerDatabase): number {
  const row = db.prepare("pragma user_version").get() as { user_version?: unknown } | undefined;
  const value = row?.user_version;
  return typeof value === "number" ? value : Number.NaN;
}

export interface MigrationReport {
  readonly from: number;
  readonly to: number;
  readonly applied: readonly number[];
}

/**
 * Bring the database to `LEDGER_SCHEMA_VERSION`. Idempotent: a second call
 * applies nothing. Each migration runs in its own transaction and moves
 * `user_version` with it, so a crash mid-migration leaves a clean version.
 */
export function migrateLedger(db: LedgerDatabase): MigrationReport {
  const from = readSchemaVersion(db);
  if (!Number.isInteger(from) || from < 0 || from > LEDGER_SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(from, LEDGER_SCHEMA_VERSION);
  }

  const pending = LEDGER_MIGRATIONS.filter((migration) => migration.version > from).sort(
    (left, right) => left.version - right.version,
  );

  const applied: number[] = [];
  for (const migration of pending) {
    db.exec("begin");
    try {
      db.exec(migration.sql);
      // `user_version` takes a literal, not a bound parameter.
      db.exec(`pragma user_version = ${migration.version}`);
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
    applied.push(migration.version);
  }

  return { from, to: LEDGER_SCHEMA_VERSION, applied };
}
