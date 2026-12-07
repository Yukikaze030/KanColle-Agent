// Finds Damecon's data folder the way Damecon itself chooses it (data-location.json in the default
// app data folder) and KC3Kai's storage in it. A portable install keeps its data beside the app,
// which can't be found from outside, so that case has to be given explicitly.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Environment {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}

export const currentEnvironment = (): Environment => ({
  platform: process.platform,
  home: os.homedir(),
  env: process.env,
});

/** Where kc3 keeps its databases and downloads. */
export function cacheDir({ platform, home, env }: Environment): string {
  if (platform === "darwin") return path.join(home, "Library", "Caches", "kc3kai-reader");
  if (platform === "win32") return path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "kc3kai-reader");
  return path.join(env.XDG_CACHE_HOME ?? path.join(home, ".cache"), "kc3kai-reader");
}

export interface DataFolder {
  dataDir: string;
  via: string;
}

const APP_NAME = "Damecon";

/** Electron's userData folder for Damecon before Damecon relocates it. */
export function defaultAppDataDir({ platform, home, env }: Environment): string {
  if (platform === "darwin") return path.join(home, "Library", "Application Support", APP_NAME);
  if (platform === "win32") return path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), APP_NAME);
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), APP_NAME);
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const exists = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Damecon keeps its data beside the app, and where the app is can't be known from outside. */
export class PortableDataError extends Error {
  constructor() {
    super("Damecon keeps its data beside the app");
  }
}

/** The data folder Damecon uses, chosen the way Damecon chooses it. */
export function candidateDataFolders(environment: Environment): DataFolder[] {
  const appData = defaultAppDataDir(environment);
  const locator = readJson(path.join(appData, "data-location.json"));
  const location = typeof locator?.location === "string" ? locator.location : "appdata";
  if (location === "appdir") throw new PortableDataError();
  const custom = typeof locator?.customPath === "string" ? locator.customPath : null;
  if (location === "home") return [{ dataDir: path.join(environment.home, APP_NAME), via: "data-location.json (home)" }];
  if (location === "custom" && custom && exists(custom)) return [{ dataDir: custom, via: "data-location.json (custom)" }];
  // Damecon falls back to the default folder for a custom folder that's gone, and for unknown values
  return [{ dataDir: appData, via: `data-location.json (${location === "appdata" ? "appdata" : "default"})` }];
}

/** Files in a folder with their size and modification time; files that can't be looked at are left out. */
export function listFiles(dir: string): { name: string; size: number; mtimeMs: number }[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const stat = fs.statSync(path.join(dir, name));
      return [{ name, size: stat.size, mtimeMs: stat.mtimeMs }];
    } catch {
      return []; // vanished meanwhile, or not ours to read
    }
  });
}

export interface ExtensionStore {
  extensionId: string;
  indexedDbDir: string;
  localStorageDir: string;
  /** newest modification time of its IndexedDB files, ms */
  newestWrite: number;
}

const IDB_FOLDER = /^chrome-extension_([a-p]{32})_0\.indexeddb\.leveldb$/;

/** Extension IndexedDB folders in a data folder's profile, newest write first. */
export function extensionStores(dataDir: string): ExtensionStore[] {
  const profile = path.join(dataDir, "userdata");
  const idbRoot = path.join(profile, "IndexedDB");
  let names: string[];
  try {
    names = fs.readdirSync(idbRoot);
  } catch {
    return [];
  }
  return names
    .map((name) => IDB_FOLDER.exec(name))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => {
      const indexedDbDir = path.join(idbRoot, m[0]);
      const newestWrite = Math.max(0, ...listFiles(indexedDbDir).map((f) => f.mtimeMs));
      return { extensionId: m[1]!, indexedDbDir, localStorageDir: path.join(profile, "Local Storage", "leveldb"), newestWrite };
    })
    .sort((a, b) => b.newestWrite - a.newestWrite);
}
