/**
 * Minimal ambient types for Node's built-in SQLite driver.
 *
 * The core package deliberately has no `@types/node` (and no runtime
 * dependency at all — AGENT_INIT §5). Declaring only the surface this package
 * uses keeps `tsc --noEmit` honest without adding a dependency for it.
 *
 * Any driver can be used instead: see `LedgerDatabase` in `schema.ts`.
 */

declare module "node:sqlite" {
  export type SQLInputValue = string | number | bigint | null | Uint8Array;

  export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export interface StatementSync {
    run(...params: SQLInputValue[]): StatementResultingChanges;
    get(...params: SQLInputValue[]): unknown;
    all(...params: SQLInputValue[]): unknown[];
  }

  export interface DatabaseSyncOptions {
    open?: boolean;
    readOnly?: boolean;
    enableForeignKeyConstraints?: boolean;
  }

  export class DatabaseSync {
    constructor(path: string, options?: DatabaseSyncOptions);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
