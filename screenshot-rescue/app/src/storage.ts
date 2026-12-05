/**
 * The one thing the app persists that is not the ledger: the imported
 * `library.json` text (D9).
 *
 * It is app-owned state, so the table is created by the app and is deliberately
 * not a core migration — core only ever sees the parsed index. Keeping the raw
 * text means a later build can re-parse a snapshot it already has, and nothing
 * here writes back to the file the user picked.
 */

import type { LedgerDatabase } from "screenshot-rescue-core";

const SNAPSHOT_KEY = "library_snapshot";

export function ensureAppTables(db: LedgerDatabase): void {
  db.exec("create table if not exists app_setting (key text primary key, value text not null)");
}

export function saveLibrarySnapshot(db: LedgerDatabase, text: string): void {
  db.prepare(
    "insert into app_setting (key, value) values (?, ?) " +
      "on conflict (key) do update set value = excluded.value",
  ).run(SNAPSHOT_KEY, text);
}

export function loadLibrarySnapshot(db: LedgerDatabase): string | null {
  const row = db.prepare("select value from app_setting where key = ?").get(SNAPSHOT_KEY) as
    | { value?: unknown }
    | undefined;
  return typeof row?.value === "string" ? row.value : null;
}
