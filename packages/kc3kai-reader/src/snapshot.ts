import fs from "node:fs";
import { loadQuests } from "./quests.js";
import { readIndexedDb, readLocalStorage, type IdbContents } from "./idb.js";
import { candidateDataFolders, currentEnvironment, extensionStores, type DataFolder, type Environment } from "./locate.js";
import type { Kc3Snapshot, Kc3Source } from "./types.js";

export const KC3_DATABASE = "KC3";

export class Kc3NotFoundError extends Error {
  constructor(readonly searched: string[]) {
    super("KC3Kai data not found");
  }
}

export interface SnapshotOptions {
  /** Damecon's data folder (the one holding `userdata/`); overrides KC3KAI_DATA_DIR and the search. */
  dataDir?: string;
  environment?: Environment;
}

export function dataFolders(options: SnapshotOptions = {}): DataFolder[] {
  const environment = options.environment ?? currentEnvironment();
  if (options.dataDir) return [{ dataDir: options.dataDir, via: "--data-dir" }];
  const fromEnv = environment.env.KC3KAI_DATA_DIR;
  if (fromEnv) return [{ dataDir: fromEnv, via: "KC3KAI_DATA_DIR" }];
  return candidateDataFolders(environment);
}

// Damecon may compact LevelDB files while we read them; a file vanishing mid-read is worth a retry.
function withRetry<T>(read: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return read();
    } catch (error) {
      if (attempt >= 3) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

/** Reads KC3Kai's IndexedDB and localStorage from Damecon's data folder (the extension written to most recently, if several match). */
export function readSnapshot(options: SnapshotOptions = {}): Kc3Snapshot {
  const environment = options.environment ?? currentEnvironment();
  const folders = dataFolders({ ...options, environment });
  const stores = folders
    .flatMap((folder) => extensionStores(folder.dataDir).map((store) => ({ ...folder, ...store })))
    .sort((a, b) => b.newestWrite - a.newestWrite);

  // Storage this reader can't handle shouldn't hide KC3Kai's, but if the unreadable one is newer
  // (Damecon keeps one per KC3Kai update channel) the data used may be stale, so it's reported.
  let firstError: unknown;
  const unreadable: Kc3Source["unreadable"] = [];
  for (const store of stores) {
    let idb: IdbContents;
    try {
      idb = withRetry(() => readIndexedDb(store.indexedDbDir));
    } catch (error) {
      firstError ??= error;
      unreadable.push({ extensionId: store.extensionId, reason: (error as Error).message });
      continue;
    }
    const database = idb.databases.get(KC3_DATABASE);
    if (!database) continue;
    const local = fs.existsSync(store.localStorageDir)
      ? withRetry(() => readLocalStorage(store.localStorageDir, `chrome-extension://${store.extensionId}`))
      : { items: {}, newestWrite: 0 };
    // each store decodes when a table reads it, so only one is in memory at a time
    const stores: Record<string, unknown[]> = {};
    for (const [name, read] of database.stores) Object.defineProperty(stores, name, { get: read, enumerable: true });
    const questData = loadQuests(store.dataDir, store.extensionId, environment);
    return {
      idb: stores,
      localStorage: local.items,
      questInfo: questData.quests,
      source: {
        dataDir: store.dataDir,
        via: store.via,
        extensionId: store.extensionId,
        readAt: new Date().toISOString(),
        newestWrite: new Date(idb.newestWrite).toISOString(),
        skipped: idb.skipped,
        unreadable,
        questData: questData.sources,
      },
    };
  }
  if (firstError) throw firstError;
  throw new Kc3NotFoundError(folders.map((f) => `${f.dataDir} (${f.via})`));
}
