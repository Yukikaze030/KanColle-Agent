/**
 * Quest master data from two MIT-licensed, actively maintained sources, pinned in
 * scripts/quest-sources.json (commit + SHA-256 of the parsed JSON), like remodel-sources.json:
 * - KC3Kai/kc3-translations data/jp + data/scn quests.json: quest numbers (Bd1, B176…),
 *   Japanese names, conditions, notes, Chinese names;
 * - antest1/kcanotify-gamedata files/quests-jp.json: resource rewards (KC3Kai's data has none:
 *   it reads them from the game at run time).
 * Neither has prerequisites. The mapping itself is packages/kancolle-data-mcp/src/adapters/quests.ts.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchJson } from "./fetch-json.mjs";
import { buildQuests } from "../packages/kancolle-data-mcp/src/adapters/quests.ts";

const SOURCES = ["kc3-quests-jp", "kc3-quests-scn", "kcanotify-quests-jp"];
const SCHEMA_VERSION = 1;

/** Only quest ids: KC3Kai's files end with an "eof" marker. */
const questEntries = (data) => Object.entries(data ?? {}).filter(([id]) => /^\d+$/.test(id));

function trim(raw) {
  const pick = (data, fields) =>
    Object.fromEntries(questEntries(data).map(([id, q]) => [id, Object.fromEntries(fields.filter((f) => q[f] != null).map((f) => [f, q[f]]))]));
  return {
    kc3_jp: pick(raw["kc3-quests-jp"], ["code", "name", "desc", "memo"]),
    kc3_scn: pick(raw["kc3-quests-scn"], ["name"]),
    kcanotify: pick(raw["kcanotify-quests-jp"], ["code", "name", "desc", "rewards", "resources"]),
  };
}

export async function importQuestData({ root, outputDir, refresh = false }) {
  const sources = JSON.parse(readFileSync(join(root, "scripts/quest-sources.json"), "utf8"));
  const pinned = Object.fromEntries(SOURCES.map((key) => [key, sources[key]]));
  const cachePath = join(outputDir, "quests-raw.json");
  let cached = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : null;
  if (refresh || cached?.schema_version !== SCHEMA_VERSION || JSON.stringify(cached?.sources) !== JSON.stringify(pinned)) {
    const raw = {};
    for (const key of SOURCES) {
      const data = await fetchJson(sources[key]);
      const hash = createHash("sha256").update(JSON.stringify(data)).digest("hex");
      if (hash !== sources[`${key}_sha256`]) throw new Error(`${key} hash mismatch; update the reviewed source pin and hash together`);
      raw[key] = data;
    }
    cached = { schema_version: SCHEMA_VERSION, sources: pinned, ...trim(raw) };
    // Cache only after every source checked out.
    writeFileSync(cachePath + ".tmp", JSON.stringify(cached));
    renameSync(cachePath + ".tmp", cachePath);
  }
  return { quests: buildQuests(cached), sources: pinned };
}
