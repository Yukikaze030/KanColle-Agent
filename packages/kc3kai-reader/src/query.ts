import { DatabaseSync } from "./sqlite.js";

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  /** More rows matched than were returned. */
  truncated: boolean;
}

export class NotReadOnlyError extends Error {}
export class MultipleStatementsError extends Error {}

// A read-only connection still lets VACUUM INTO create files and ATTACH open other databases,
// so only statements that start as a query get through.
const QUERY_START = /^(SELECT|WITH|VALUES|EXPLAIN)\b/i;

function withoutLeadingComments(sql: string): string {
  return sql.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)*/, "");
}

/** Runs one SQL statement on a read-only connection and returns at most `limit` rows. */
export function runQuery(databasePath: string, sql: string, limit: number): QueryResult {
  if (!QUERY_START.test(withoutLeadingComments(sql))) throw new NotReadOnlyError("only queries are allowed");
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON");
    const statement = db.prepare(sql);
    // prepare() compiles only the first statement; any after it would be silently skipped
    if (compiles(db, sql.slice(statement.sourceSQL.length))) throw new MultipleStatementsError("more than one statement");
    // arrays keep columns that share a name (s.id, g.id), and columns() names them even with no rows
    statement.setReturnArrays(true);
    const columns = statement.columns().map((c) => c.name);
    const rows: unknown[][] = [];
    let truncated = false;
    for (const row of statement.iterate()) {
      if (rows.length === limit) {
        truncated = true;
        break;
      }
      rows.push(row as unknown as unknown[]);
    }
    return { columns, rows, truncated };
  } finally {
    db.close();
  }
}

/** Whether `sql` holds a statement (not just whitespace, semicolons and comments), by SQLite's own parser. */
function compiles(db: DatabaseSync, sql: string): boolean {
  if (!sql.trim()) return false;
  try {
    db.prepare(sql);
    return true;
  } catch (error) {
    return !/contains no statements/i.test((error as Error).message);
  }
}

const CELL_LIMIT = 300;

function cell(value: unknown, full: boolean): string {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  let text = String(value).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r?\n/g, "\\n");
  if (!full && text.length > CELL_LIMIT) text = `${text.slice(0, CELL_LIMIT)}…(+${text.length - CELL_LIMIT})`;
  return text;
}

/** Tab-separated with a header row: compact for a model to read. */
export function formatTsv(result: QueryResult, full = false): string {
  return [result.columns, ...result.rows].map((row) => row.map((v) => cell(v, full)).join("\t")).join("\n");
}
