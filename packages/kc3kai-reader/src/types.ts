/** KC3Kai's stored data, decoded from Damecon's profile. Read-only. */
export interface Kc3Snapshot {
  /** IndexedDB object store name (e.g. "sortie", "battle") → its records, as stored by KC3Kai. */
  idb: Record<string, unknown[]>;
  /** localStorage key (e.g. "ships", "raw") → JSON.parse'd value, or the raw string when it isn't JSON. */
  localStorage: Record<string, unknown>;
  /** Quest numbers and names by quest id (KC3Kai's saved data has none). */
  questInfo: Record<string, { code?: string; name?: string; nameZh?: string }>;
  source: Kc3Source;
}

export interface Kc3Source {
  /** Damecon's data folder (the one holding `userdata/`). */
  dataDir: string;
  /** How dataDir was chosen, e.g. "data-location.json (appdata)", "--data-dir", "KC3KAI_DATA_DIR". */
  via: string;
  /** KC3Kai's extension id in that profile. */
  extensionId: string;
  /** ISO time the files were read. */
  readAt: string;
  /** Newest modification time of KC3Kai's IndexedDB files, ISO (the shared localStorage files don't count). */
  newestWrite: string;
  /** Extension storage newer than the one used that couldn't be read, e.g. KC3Kai's current update channel. */
  unreadable: { extensionId: string; reason: string }[];
  /** Where quest numbers and names came from, e.g. ["KC3Kai 35.8.2", "kcwiki 2026-12-03T…"]. */
  questData: string[];
  /** Records that couldn't be decoded and were skipped, by store/key. */
  skipped: { where: string; reason: string }[];
}

export type ColumnType = "INTEGER" | "REAL" | "TEXT";

export interface Column {
  name: string;
  type: ColumnType;
  /** Shown by `kc3 schema`; say what the value means and its unit or enum. */
  description: string;
}

/**
 * One SQLite table built from a snapshot. Row values: number, string, boolean (stored 0/1),
 * null/undefined (NULL), or any object/array (stored as JSON text, queryable with json_extract).
 */
export interface TableDef {
  name: string;
  description: string;
  columns: Column[];
  rows(snapshot: Kc3Snapshot): Iterable<unknown[]>;
}

export interface ViewDef {
  name: string;
  description: string;
  /** The SELECT after `CREATE VIEW <name> AS`. */
  sql: string;
}

export interface Schema {
  tables: TableDef[];
  views: ViewDef[];
  /** File that defines the mapping; its contents go into the cache fingerprint. */
  source?: string;
}
