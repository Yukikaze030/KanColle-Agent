// kcwiki's quest list (kcwikizh/kcQuests, generated daily from zh.kcwiki.cn, the data poi uses),
// downloaded by the kc_update_quests tool into data/local/ and layered over the committed quest
// data at load time. It isn't committed: zh.kcwiki.cn is CC BY-NC-SA 3.0, which an MIT repository
// can't carry. It adds kcwiki's quest numbers, Chinese names and prerequisites.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MasterQuest } from "@kancolle-agent/shared";

export const KCWIKI_URLS = [
  "https://kcwikizh.github.io/kcQuests/quests-scn.json",
  "https://kcwikizh.github.io/kcQuests/quests-scn-new.json", // the newest quests, ahead of the main file
];

export interface KcwikiQuestFile {
  downloaded_at?: string;
  quests: Record<string, { code?: string; name?: string; pre?: string[] }>;
}

export interface QuestOverlayStatus {
  source: string;
  downloaded_at?: string;
  quests: number;
  prerequisites: number;
  /** prerequisite numbers that match no quest (often a past season's quest) */
  unresolved: number;
}

/** Downloads kcwiki's quest list to `path`. On any failure the file already there is left as it was. */
export async function downloadKcwikiQuests(path: string, fetchImpl: typeof fetch = fetch): Promise<KcwikiQuestFile> {
  const quests: KcwikiQuestFile["quests"] = {};
  for (const url of KCWIKI_URLS) {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${url}: response is not a quest list`);
    Object.assign(quests, data);
  }
  if (!Object.keys(quests).some((id) => /^\d+$/.test(id))) throw new Error("kcwiki's quest list is empty");
  const file = { downloaded_at: new Date().toISOString(), urls: KCWIKI_URLS, quests };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(file));
  renameSync(`${path}.tmp`, path);
  return file;
}

export function applyKcwikiQuests(base: MasterQuest[], file: KcwikiQuestFile): { quests: MasterQuest[]; status: Omit<QuestOverlayStatus, "source"> } {
  const kcwiki = Object.entries(file.quests ?? {}).filter(([id, q]) => /^\d+$/.test(id) && q && typeof q === "object");
  const quests = new Map(base.map((q) => [q.game_id, { ...q, alias: [...(q.alias ?? [])] }]));

  // kcwiki writes prerequisites as its own quest numbers; resolve them with kcwiki's numbers first,
  // then the committed data's for quests kcwiki doesn't list. A number two quests share names neither (null).
  const claim = (numbers: Map<string, number | null>, n: string | undefined, id: number) => {
    if (n) numbers.set(n, numbers.has(n) && numbers.get(n) !== id ? null : id);
  };
  const kcwikiNumbers = new Map<string, number | null>();
  const dataNumbers = new Map<string, number | null>();
  for (const [id, k] of kcwiki) claim(kcwikiNumbers, k.code, Number(id));
  for (const q of quests.values()) for (const n of [q.wiki_id, ...q.alias]) claim(dataNumbers, n, q.game_id);
  const byNumber = (n: string) => (kcwikiNumbers.has(n) ? kcwikiNumbers.get(n) : dataNumbers.get(n)) ?? undefined;

  const previous = new Map<number, string | undefined>();
  for (const [id, k] of kcwiki) {
    const gameId = Number(id);
    let q = quests.get(gameId);
    if (!q) {
      // newer than the committed data: kcwiki only has the Chinese name
      q = { game_id: gameId, name: k.name ?? "", prerequisites: [], unlocks: [], alias: [] };
      quests.set(gameId, q);
    }
    previous.set(gameId, q.wiki_id);
    if (k.code) q.wiki_id = q.label = k.code;
    if (k.name) q.name_zh = k.name;
    const pre = (k.pre ?? []).map((n) => [n, byNumber(n)] as const);
    q.prerequisites = [...new Set(pre.filter(([, to]) => to !== undefined && to !== gameId).map(([, to]) => to!))].sort((a, b) => a - b);
    const unresolved = pre.filter(([, to]) => to === undefined).map(([n]) => n);
    if (unresolved.length) q.unresolved_prerequisites = unresolved;
    else delete q.unresolved_prerequisites;
  }

  // a replaced number stays findable as an alias, unless it is now another quest's number
  const numbers = new Set([...quests.values()].map((q) => q.wiki_id).filter(Boolean));
  for (const q of quests.values()) {
    const old = previous.get(q.game_id);
    if (old && old !== q.wiki_id) q.alias.push(old);
    q.alias = [...new Set(q.alias)].filter((a) => a !== q.wiki_id && !numbers.has(a));
  }

  const unlocks = new Map<number, number[]>();
  for (const q of quests.values()) for (const pre of q.prerequisites ?? []) (unlocks.get(pre) ?? unlocks.set(pre, []).get(pre)!).push(q.game_id);
  for (const q of quests.values()) q.unlocks = (unlocks.get(q.game_id) ?? []).sort((a, b) => a - b);

  const all = [...quests.values()].sort((a, b) => a.game_id - b.game_id);
  return {
    quests: all,
    status: {
      ...(file.downloaded_at ? { downloaded_at: file.downloaded_at } : {}),
      quests: kcwiki.length,
      prerequisites: all.reduce((n, q) => n + (q.prerequisites?.length ?? 0), 0),
      unresolved: all.reduce((n, q) => n + (q.unresolved_prerequisites?.length ?? 0), 0),
    },
  };
}
