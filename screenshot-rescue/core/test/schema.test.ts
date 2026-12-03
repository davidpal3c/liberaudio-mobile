import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import {
  LEDGER_MIGRATIONS,
  LEDGER_SCHEMA_VERSION,
  UnsupportedSchemaVersionError,
  ledgerSchemaSql,
  migrateLedger,
  type LedgerDatabase,
} from "../src/schema.ts";

function freshDb(): LedgerDatabase {
  return new DatabaseSync(":memory:") as unknown as LedgerDatabase;
}

function schemaObjects(db: LedgerDatabase): string[] {
  return (db.prepare("select name from sqlite_master order by name").all() as { name: string }[]).map(
    (row) => row.name,
  );
}

test("a fresh database migrates from empty", () => {
  const db = freshDb();
  assert.equal(migrateLedger(db).from, 0);

  const objects = schemaObjects(db);
  for (const table of ["rescue", "rescue_alias", "scan_asset", "tombstone", "scan", "scan_skip"]) {
    assert.ok(objects.includes(table), `missing table ${table}`);
  }
  assert.ok(objects.includes("rescue_identity"), "the identity unique index is missing");
  assert.ok(objects.includes("rescue_seen"), "the content-key index is missing");

  const row = db.prepare("pragma user_version").get() as { user_version: number };
  assert.equal(row.user_version, LEDGER_SCHEMA_VERSION);
});

test("migrating twice is a no-op", () => {
  const db = freshDb();
  const first = migrateLedger(db);
  const second = migrateLedger(db);

  // Every migration applies, in order — the test must not assume how many exist.
  assert.deepEqual(
    first.applied,
    LEDGER_MIGRATIONS.map((migration) => migration.version),
  );
  assert.equal(first.from, 0);
  assert.equal(first.to, LEDGER_SCHEMA_VERSION);
  assert.deepEqual(second.applied, []);
  assert.equal(second.from, LEDGER_SCHEMA_VERSION);
  assert.equal(second.to, LEDGER_SCHEMA_VERSION);
});

test("the schema is the one in the review, in one place", () => {
  const sql = ledgerSchemaSql();
  for (const table of [
    "create table rescue",
    "create table rescue_alias",
    "create table scan_asset",
    "create table tombstone",
    "create table scan",
    "create table scan_skip",
  ]) {
    assert.ok(sql.includes(table), `the DDL lost ${table}`);
  }
  // The trust boundary and the identity rule are part of the schema, not the code.
  assert.ok(sql.includes("verified_at"));
  assert.ok(sql.includes("ifnull(isrc, content_key)"));
  assert.ok(sql.includes("ifnull(playlist_ref, '')"));
});

test("a v2 ledger gains the scan tables without losing a row", () => {
  const db = freshDb();
  for (const migration of LEDGER_MIGRATIONS.filter((entry) => entry.version <= 2)) {
    db.exec(migration.sql);
    db.exec(`pragma user_version = ${migration.version}`);
  }
  db.exec(
    "insert into rescue (content_key, artist, title, provider, state, first_seen_at, last_seen_at) " +
      "values ('a|b', 'A', 'B', 'apple_music', 'written', 1, 1)",
  );

  const report = migrateLedger(db);
  assert.deepEqual(
    report.applied,
    LEDGER_MIGRATIONS.filter((entry) => entry.version > 2).map((entry) => entry.version),
  );
  assert.ok(schemaObjects(db).includes("scan_skip"), "migration 3 did not add the skip table");
  const version = db.prepare("pragma user_version").get() as { user_version: number };
  assert.equal(version.user_version, LEDGER_SCHEMA_VERSION);
  const stored = db.prepare("select count(*) as n from rescue").get() as { n: number };
  assert.equal(stored.n, 1, "the existing rescue survived the migration");
});

test("an unknown schema version is refused with a readable message", () => {
  for (const version of [LEDGER_SCHEMA_VERSION + 1, 99]) {
    const db = freshDb();
    db.exec(`pragma user_version = ${version}`);

    assert.throws(
      () => migrateLedger(db),
      (error: unknown) =>
        error instanceof UnsupportedSchemaVersionError &&
        error.found === version &&
        error.supported === LEDGER_SCHEMA_VERSION &&
        error.message.includes(String(version)) &&
        error.message.includes(`version ${LEDGER_SCHEMA_VERSION}`) &&
        error.message.includes("Refusing to open the database"),
      `version ${version} was not refused readably`,
    );

    assert.ok(!schemaObjects(db).includes("rescue"), "a refused database must not be migrated");
  }
});

test("a database already holding the tables is not silently adopted", () => {
  // Version 0 with a v2 table is a foreign or half-written file. Migrating it
  // fails loudly on the first statement, which is the honest outcome.
  const db = freshDb();
  db.exec("create table rescue (id integer primary key)");

  assert.throws(() => migrateLedger(db), /already exists/i);
  const row = db.prepare("pragma user_version").get() as { user_version: number };
  assert.equal(row.user_version, 0, "a failed migration must not claim a version it did not reach");
});
