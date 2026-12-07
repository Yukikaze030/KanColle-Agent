import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "./sqlite.js";
import { cacheDir, currentEnvironment, extensionStores, listFiles } from "./locate.js";
import { questFiles } from "./quests.js";

export { cacheDir };
import { dataFolders, readSnapshot, type SnapshotOptions } from "./snapshot.js";
import type { Kc3Snapshot, Kc3Source, Schema } from "./types.js";


export function schemaVersion(schema: Schema): string {
  const hash = crypto.createHash("sha256").update(
    JSON.stringify([
      schema.tables.map((t) => [t.name, t.columns.map((c) => [c.name, c.type])]),
      schema.views.map((v) => [v.name, v.sql]),
    ]),
  );
  // all of the reader's code (decoding and mapping), so a new version rebuilds the cache
  if (schema.source) {
    const dir = path.dirname(schema.source);
    for (const name of fs.readdirSync(dir).filter((n) => /\.(ts|js)$/.test(n)).sort())
      hash.update(name).update(fs.readFileSync(path.join(dir, name)));
  }
  return hash.digest("hex").slice(0, 16);
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

function sqlValue(value: unknown): null | number | bigint | string {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "bigint") return value;
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));
}

export interface BuildResult {
  counts: Record<string, number>;
  /** Tables whose rows() threw; their tables are left empty. */
  failed: { table: string; reason: string }[];
}

/**
 * Writes the snapshot into a new SQLite file at outPath. It's built under a temporary name and
 * moved into place, so readers never see a half-built file; if another process got there first,
 * its file is kept (on Windows a file another process has open can't be replaced).
 */
// The cache holds the admiral's data: keep it to the user, like the browser profile it comes from.
function privateFolder(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
}

export function buildDatabase(snapshot: Kc3Snapshot, schema: Schema, outPath: string, meta: Record<string, string> = {}): BuildResult {
  privateFolder(path.dirname(outPath));
  const temp = `${outPath}.${crypto.randomUUID()}.tmp`;
  const result: BuildResult = { counts: {}, failed: [] };
  try {
    const db = new DatabaseSync(temp);
    try {
      // a journal (in memory) so a failed table's ROLLBACK is well defined
      db.exec("PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF;");
      for (const table of schema.tables) {
        db.exec(`CREATE TABLE ${quote(table.name)} (${table.columns.map((c) => `${quote(c.name)} ${c.type}`).join(", ")})`);
        const insert = db.prepare(`INSERT INTO ${quote(table.name)} VALUES (${table.columns.map(() => "?").join(", ")})`);
        let count = 0;
        db.exec("BEGIN");
        try {
          for (const row of table.rows(snapshot)) {
            insert.run(...table.columns.map((_, i) => sqlValue(row[i])));
            count++;
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          result.failed.push({ table: table.name, reason: (error as Error).message });
          count = 0;
        }
        result.counts[table.name] = count;
      }
      for (const view of schema.views) db.exec(`CREATE VIEW ${quote(view.name)} AS ${view.sql}`);
      // failures are kept with the database, so a later run that reuses it can still report them
      db.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT)");
      const setMeta = db.prepare("INSERT INTO _meta VALUES (?, ?)");
      const source: Record<keyof Kc3Source, unknown> = snapshot.source;
      // without the player's id, current state is empty and history can't be narrowed to one account
      const accountUnknown = (snapshot.localStorage.player as { id?: unknown } | undefined)?.id == null ? "1" : "";
      for (const [key, value] of Object.entries({ ...source, ...meta, failed: result.failed, accountUnknown }))
        setMeta.run(key, String(sqlValue(value) ?? ""));
    } finally {
      db.close();
    }
    if (process.platform !== "win32") fs.chmodSync(temp, 0o600);
    try {
      fs.renameSync(temp, outPath);
    } catch (error) {
      if (!fs.existsSync(outPath)) throw error; // another process built the same file and holds it open
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return result;
}

/** Fingerprint of everything the cache depends on, cheap enough to check before every query. */
function fingerprint(options: SnapshotOptions, schema: Schema): string {
  const environment = options.environment ?? currentEnvironment();
  const hash = crypto.createHash("sha256").update(schemaVersion(schema));
  for (const folder of dataFolders(options)) {
    hash.update(folder.dataDir);
    for (const store of extensionStores(folder.dataDir)) {
      for (const dir of [store.indexedDbDir, store.localStorageDir]) {
        for (const file of listFiles(dir).sort((a, b) => a.name.localeCompare(b.name)))
          hash.update(`${dir}/${file.name}:${file.size}:${file.mtimeMs}`);
      }
      // quest numbers and names: KC3Kai's own (updated with KC3Kai) and kcwiki's download
      for (const file of questFiles(folder.dataDir, store.extensionId, environment)) {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        hash.update(`${file}:${stat?.size ?? "-"}:${stat?.mtimeMs ?? "-"}`);
      }
    }
  }
  return hash.digest("hex").slice(0, 32);
}

export interface EnsureOptions extends SnapshotOptions {
  schema: Schema;
  /** Rebuild even when the cache looks current. */
  rebuild?: boolean;
  /** Folder for the cached databases; defaults to the per-user cache folder. */
  cacheDir?: string;
}

export interface EnsureResult {
  path: string;
  rebuilt: boolean;
  build?: BuildResult;
}

// Each state of KC3Kai's data gets its own file, named by fingerprint: a rebuild never has to replace
// a file another kc3 process may be reading, and stale files are removed when nothing holds them.
const CACHE_FILE = /^kc3-[0-9a-f]{32}\.sqlite$/;
const STALE_TEMP_MS = 60 * 60 * 1000;

function removeStale(dir: string, keep: string) {
  for (const file of listFiles(dir)) {
    const stale = (CACHE_FILE.test(file.name) && file.name !== keep) || (file.name.endsWith(".tmp") && Date.now() - file.mtimeMs > STALE_TEMP_MS);
    if (!stale) continue;
    try {
      fs.rmSync(path.join(dir, file.name), { force: true });
    } catch {
      // still open in another process (Windows); a later run removes it
    }
  }
}

/** Returns an up-to-date SQLite file, rebuilding it from KC3Kai's storage when anything changed. */
export function ensureDatabase(options: EnsureOptions): EnsureResult {
  const environment = options.environment ?? currentEnvironment();
  const dir = options.cacheDir ?? cacheDir(environment);
  const name = `kc3-${fingerprint({ ...options, environment }, options.schema)}.sqlite`;
  const file = path.join(dir, name);
  if (!options.rebuild && fs.existsSync(file)) return { path: file, rebuilt: false };
  const snapshot = readSnapshot({ ...options, environment });
  if (options.rebuild) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // open in another process (Windows): the existing file stays, built from the same data
    }
  }
  const build = buildDatabase(snapshot, options.schema, file, {
    schemaVersion: schemaVersion(options.schema),
    builtAt: new Date().toISOString(),
  });
  removeStale(dir, name);
  return { path: file, rebuilt: true, build };
}
