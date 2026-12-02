/**
 * The `node:sqlite` driver — for tests and Node tooling only.
 *
 * This is deliberately **not** exported from `index.ts`: the app must reach
 * SQLite through expo-sqlite, and a React Native bundle has no `node:sqlite`.
 * Both drivers satisfy `LedgerDatabase` in `schema.ts`, so the ledger code and
 * the DDL are shared rather than copied.
 */

import { DatabaseSync } from "node:sqlite";

import { createLedger, type Ledger } from "./ledger.ts";
import type { LedgerDatabase } from "./schema.ts";

/** A private in-memory ledger, used by the tests. */
export function openMemoryLedger(): Ledger {
  return createLedger(new DatabaseSync(":memory:") as unknown as LedgerDatabase);
}

/** A ledger backed by a file on disk, with WAL on (ignored for `:memory:`). */
export function openFileLedger(path: string): Ledger {
  const db = new DatabaseSync(path);
  db.exec("pragma journal_mode = WAL");
  return createLedger(db as unknown as LedgerDatabase);
}
