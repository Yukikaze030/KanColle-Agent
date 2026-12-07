import { createRequire } from "node:module";
import type * as Sqlite from "node:sqlite";

// Loaded through require because Vite (which runs the tests) doesn't treat node:sqlite as a builtin.
export const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof Sqlite;
export type DatabaseSync = Sqlite.DatabaseSync;
export type StatementSync = Sqlite.StatementSync;
