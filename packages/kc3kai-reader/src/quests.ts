// Quest numbers and names, which KC3Kai's saved data doesn't hold: from the quest data KC3Kai ships
// with (in Damecon's extension folder), overridden by kcwiki's kcQuests when `kc3 update-quests`
// has downloaded it (kcwiki follows new and seasonal quests sooner; poi uses the same data).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cacheDir, listFiles, type Environment } from "./locate.js";

export interface QuestInfo {
  /** quest number, e.g. "Bd1", "B176" */
  code?: string;
  /** Japanese name */
  name?: string;
  /** Chinese name */
  nameZh?: string;
}

export const KCWIKI_URLS = [
  "https://kcwikizh.github.io/kcQuests/quests-scn.json",
  "https://kcwikizh.github.io/kcQuests/quests-scn-new.json", // the newest quests, ahead of the main file
];

export const kcwikiFile = (environment: Environment) => path.join(cacheDir(environment), "kcwiki-quests.json");

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Chromium's extension id: SHA-256 of the manifest key (or of the folder path), first 32 hex digits as a–p. */
function extensionId(folder: string, manifest: { key?: string }): string {
  const source = manifest.key ? Buffer.from(manifest.key, "base64") : Buffer.from(folder);
  const hex = crypto.createHash("sha256").update(source).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

/** The folder KC3Kai was loaded from: Damecon's own channels under extensions/, or the web store's copy. */
export function extensionFolder(dataDir: string, id: string): string | null {
  const local = path.join(dataDir, "extensions");
  for (const { name } of listFiles(local)) {
    const folder = path.join(local, name);
    const manifest = readJson(path.join(folder, "manifest.json"));
    if (manifest && extensionId(folder, manifest) === id) return folder;
  }
  const store = path.join(dataDir, "userdata", "Extensions", id);
  const versions = listFiles(store).map((f) => f.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return versions.length ? path.join(store, versions[0]!) : null;
}

/** The files quest info comes from, for the cache fingerprint. */
export function questFiles(dataDir: string, id: string, environment: Environment): string[] {
  const folder = extensionFolder(dataDir, id);
  const lang = folder ? path.join(folder, "data", "lang", "data") : null;
  return [...(lang ? [path.join(lang, "jp", "quests.json"), path.join(lang, "scn", "quests.json")] : []), kcwikiFile(environment)];
}

export interface QuestData {
  quests: Record<string, QuestInfo>;
  /** e.g. "KC3Kai 35.8.2, kcwiki 2026-12-03T…" */
  sources: string[];
}

export function loadQuests(dataDir: string, id: string, environment: Environment): QuestData {
  const quests: Record<string, QuestInfo> = {};
  const sources: string[] = [];
  const merge = (from: Record<string, any> | null, take: (q: any) => QuestInfo) => {
    for (const [questId, q] of Object.entries(from ?? {})) {
      const info = take(q);
      const entry = (quests[questId] ??= {});
      for (const [k, v] of Object.entries(info)) if (typeof v === "string" && v) (entry as Record<string, string>)[k] = v;
    }
  };

  const folder = extensionFolder(dataDir, id);
  if (folder) {
    const lang = path.join(folder, "data", "lang", "data");
    const jp = readJson(path.join(lang, "jp", "quests.json"));
    const scn = readJson(path.join(lang, "scn", "quests.json"));
    merge(jp, (q) => ({ code: q.code, name: q.name }));
    merge(scn, (q) => ({ nameZh: q.name }));
    if (jp || scn) sources.push(`KC3Kai ${readJson(path.join(folder, "manifest.json"))?.version ?? "?"}`);
  }
  const kcwiki = readJson(kcwikiFile(environment));
  if (kcwiki?.quests) {
    merge(kcwiki.quests, (q) => ({ code: q.code, nameZh: q.name }));
    // shown with the other times kc3 prints: JST, to the minute
    const at = Date.parse(kcwiki.downloadedAt);
    const jst = Number.isFinite(at) ? `${new Date(at + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ")} JST` : "?";
    sources.push(`kcwiki ${jst}`);
  }
  return { quests, sources };
}

/** Downloads kcwiki's quest list into the cache folder; returns how many quests it has. */
export async function updateKcwikiQuests(environment: Environment, fetchImpl: typeof fetch = fetch): Promise<number> {
  const quests: Record<string, unknown> = {};
  for (const url of KCWIKI_URLS) {
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const data = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${url}: not a quest list`);
    Object.assign(quests, data);
  }
  const file = kcwikiFile(environment);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ downloadedAt: new Date().toISOString(), urls: KCWIKI_URLS, quests }));
  fs.renameSync(temp, file);
  return Object.keys(quests).length;
}
