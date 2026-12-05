/**
 * The app's SQLite driver for the core ledger (D5).
 *
 * `expo-sqlite`'s sync API behind the `LedgerDatabase` shape the core declares,
 * so the DDL and every query stay in one place and no driver leaks into core.
 *
 * `prepare` is a thin wrapper over the database's single-shot helpers rather
 * than a real prepared statement: core prepares once and may run the statement
 * in a loop, and re-parsing that SQL per call costs nothing at this size while
 * leaving no statement handles to finalise or leak.
 */

import { openDatabaseSync, type SQLiteBindValue } from "expo-sqlite";
import type { LedgerDatabase, LedgerStatement, LedgerValue } from "screenshot-rescue-core";

function bindable(params: readonly LedgerValue[]): SQLiteBindValue[] {
  // Core binds text, numbers, null and bytes only. A bigint is widened rather
  // than rejected: it can only be a row id or a clock, both well inside the
  // safe range for a local ledger.
  return params.map((value) => (typeof value === "bigint" ? Number(value) : value)) as SQLiteBindValue[];
}

export function openLedgerDatabase(name = "liberaudio.db"): LedgerDatabase {
  const db = openDatabaseSync(name);
  // WAL keeps a write from blocking the read the recap does right after it.
  db.execSync("pragma journal_mode = wal");

  const prepare = (sql: string): LedgerStatement => ({
    run: (...params) => {
      const result = db.runSync(sql, bindable(params));
      return { changes: result.changes, lastInsertRowid: result.lastInsertRowId };
    },
    get: (...params) => db.getFirstSync<unknown>(sql, bindable(params)) ?? undefined,
    all: (...params) => db.getAllSync<unknown>(sql, bindable(params)),
  });

  return {
    exec: (sql) => db.execSync(sql),
    prepare,
    close: () => db.closeSync(),
  };
}
