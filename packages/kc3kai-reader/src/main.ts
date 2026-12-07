import fs from "node:fs";
import { DatabaseSync } from "./sqlite.js";
import { ensureDatabase, type EnsureResult } from "./build.js";
import { formatTsv, MultipleStatementsError, NotReadOnlyError, runQuery } from "./query.js";
import { jst, schema } from "./schema.js";
import { PortableDataError } from "./locate.js";
import { Kc3NotFoundError } from "./snapshot.js";
import { currentEnvironment } from "./locate.js";
import { updateKcwikiQuests } from "./quests.js";
import { text } from "./text.js";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;

export const EXIT = { ok: 0, usage: 1, noData: 2, sql: 3, network: 4 } as const;

interface Options {
  dataDir?: string;
  rebuild: boolean;
  limit: number;
  json: boolean;
  full: boolean;
  args: string[];
}

export function parse(input: string[]): Options | string {
  const options: Options = { rebuild: false, limit: DEFAULT_LIMIT, json: false, full: false, args: [] };
  // --limit=5 means --limit 5 (an argument with spaces or newlines is SQL, never an option)
  const argv = input.flatMap((arg) => {
    const m = /^(--[\w-]+)=(\S*)$/.exec(arg);
    return m ? [m[1]!, m[2]!] : [arg];
  });
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      options.args.push(...argv.slice(i + 1)); // everything after is positional
      break;
    }
    if (arg === "--data-dir") {
      const value = argv[++i];
      if (!value) return text.missingValue("--data-dir");
      options.dataDir = value;
    } else if (arg === "--limit") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) return text.badLimit(MAX_LIMIT);
      options.limit = Math.min(value, MAX_LIMIT);
    } else if (arg === "--rebuild") options.rebuild = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--full") options.full = true;
    else if (arg === "-h" || arg === "--help") options.args.unshift("help");
    // SQL can start with a "--" comment; only a bare word like --foo is taken for an option
    else if (/^--[\w-]+$/.test(arg)) return text.unknownOption(arg);
    else options.args.push(arg);
  }
  return options;
}

// Another kc3 run may rebuild the cache and remove the file this one is about to open; that's
// noticed when the file is gone, and the command runs again on the current file.
let opened: string | undefined;
class CacheGoneError extends Error {}

function open(options: Options): EnsureResult {
  const result = ensureDatabase({ schema, rebuild: options.rebuild, ...(options.dataDir ? { dataDir: options.dataDir } : {}) });
  opened = result.path;
  return result;
}

function list<T>(value: string | undefined): T[] {
  try {
    return JSON.parse(value ?? "[]");
  } catch {
    return [];
  }
}

/** Warnings that hold for everything read from this database. */
function warnings(m: Record<string, string>): string[] {
  return [
    ...list<{ extensionId: string; reason: string }>(m.unreadable).map((u) => text.unreadable(u.extensionId, u.reason)),
    ...list<{ table: string; reason: string }>(m.failed).map((f) => text.tableFailed(f.table, f.reason)),
    ...(list(m.skipped).length ? [text.statusSkipped(list(m.skipped).length)] : []),
    ...(m.accountUnknown === "1" ? [text.accountUnknown] : []),
  ];
}

function lastPort(path: string): string | undefined {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT last_port FROM player").get() as { last_port?: string } | undefined)?.last_port;
  } finally {
    db.close();
  }
}

function meta(path: string): Record<string, string> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare("SELECT key, value FROM _meta").all() as { key: string; value: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  } finally {
    db.close();
  }
}

function counts(path: string): Record<string, number> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const out: Record<string, number> = {};
    for (const table of schema.tables) {
      const row = db.prepare(`SELECT count(*) AS n FROM "${table.name}"`).get() as { n: number };
      out[table.name] = row.n;
    }
    return out;
  } finally {
    db.close();
  }
}

function status(options: Options): number {
  const result = open(options);
  const m = meta(result.path);
  // the same clock as the tables
  const time = (iso: string | undefined) => `${jst(Date.parse(iso ?? "") / 1000) ?? "?"} JST`;
  const lines = [
    text.statusDataDir(m.dataDir ?? "", m.via ?? ""),
    text.statusExtension(m.extensionId ?? ""),
    text.statusLastPort(`${lastPort(result.path) ?? "?"} JST`),
    text.statusNewestWrite(time(m.newestWrite)),
    text.statusBuilt(time(m.builtAt), result.rebuilt),
    text.statusCache(result.path),
    text.statusQuestData(list<string>(m.questData).join("、") || "-"),
  ];
  lines.push(...warnings(m));
  lines.push("", text.rowsHeader);
  for (const [table, n] of Object.entries(counts(result.path))) lines.push(`  ${table}\t${n}`);
  console.log(lines.join("\n"));
  return EXIT.ok;
}

function describeSchema(options: Options): number {
  const result = open(options);
  const n = counts(result.path);
  const wanted = options.args.slice(1);
  if (!wanted.length) {
    const lines = [text.tablesHeader];
    for (const t of schema.tables) lines.push(`  ${t.name} (${n[t.name]})\t${t.description}`);
    if (schema.views.length) {
      lines.push("", text.viewsHeader);
      for (const v of schema.views) lines.push(`  ${v.name}\t${v.description}`);
    }
    lines.push("", text.schemaHint);
    console.log(lines.join("\n"));
    return EXIT.ok;
  }
  const lines: string[] = [];
  for (const name of wanted) {
    const table = schema.tables.find((t) => t.name === name);
    const view = schema.views.find((v) => v.name === name);
    if (table) {
      lines.push(`${table.name} (${n[table.name]}): ${table.description}`);
      for (const c of table.columns) lines.push(`  ${c.name}\t${c.type}\t${c.description}`);
    } else if (view) {
      lines.push(`${view.name}: ${view.description}`, `  ${view.sql.replace(/\s+/g, " ").trim()}`);
    } else {
      console.error(text.noSuchTable(name));
      return EXIT.usage;
    }
    lines.push("");
  }
  console.log(lines.join("\n").trimEnd());
  return EXIT.ok;
}

function query(options: Options): number {
  let sql = options.args[1];
  if (sql === "-") sql = fs.readFileSync(0, "utf8");
  if (!sql?.trim()) {
    console.error(text.missingSql);
    return EXIT.usage;
  }
  const result = open(options);
  let rows;
  try {
    rows = runQuery(result.path, sql, options.limit);
  } catch (error) {
    if (!fs.existsSync(result.path)) throw new CacheGoneError();
    console.error(
      error instanceof NotReadOnlyError ? text.notReadOnly
      : error instanceof MultipleStatementsError ? text.multipleStatements
      : text.sqlError((error as Error).message),
    );
    return EXIT.sql;
  }
  for (const warning of warnings(meta(result.path))) console.error(warning);
  if (options.json) console.log(JSON.stringify(rows));
  else {
    console.log(formatTsv(rows, options.full));
    if (rows.truncated) console.log(text.truncated(options.limit, MAX_LIMIT));
    else if (!rows.rows.length) console.log(text.noRows);
  }
  return EXIT.ok;
}

async function updateQuests(): Promise<number> {
  try {
    console.log(text.questsUpdated(await updateKcwikiQuests(currentEnvironment())));
    return EXIT.ok;
  } catch (error) {
    console.error(text.questsUpdateFailed((error as Error).message));
    return EXIT.network;
  }
}

export async function main(argv: string[]): Promise<number> {
  const options = parse(argv);
  if (typeof options === "string") {
    console.error(options);
    return EXIT.usage;
  }
  const command = options.args[0];
  if (command === "update-quests") return updateQuests();
  const run = () => {
    if (command === "status") return status(options);
    if (command === "schema") return describeSchema(options);
    if (command === "query") return query(options);
    console.log(text.usage(DEFAULT_LIMIT, MAX_LIMIT));
    return command && command !== "help" ? EXIT.usage : EXIT.ok;
  };
  try {
    try {
      return run();
    } catch (error) {
      if (error instanceof CacheGoneError || (opened && !fs.existsSync(opened))) return run();
      throw error;
    }
  } catch (error) {
    if (error instanceof Kc3NotFoundError) {
      console.error(text.notFound(error.searched));
      return EXIT.noData;
    }
    if (error instanceof PortableDataError) {
      console.error(text.portable);
      return EXIT.noData;
    }
    throw error;
  }
}
