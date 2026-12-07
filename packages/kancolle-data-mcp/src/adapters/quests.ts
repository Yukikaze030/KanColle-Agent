// Quest master data from KC3Kai/kc3-translations (numbers, Japanese and Chinese names, conditions,
// notes) and antest1/kcanotify-gamedata (resource rewards). See scripts/quest-import.mjs.
import type { MasterQuest } from "@kancolle-agent/shared";

export interface QuestSources {
  /** kc3-translations data/jp/quests.json, trimmed to code, name, desc, memo */
  kc3_jp: Record<string, { code?: string; name?: string; desc?: string; memo?: string }>;
  /** kc3-translations data/scn/quests.json, trimmed to name */
  kc3_scn: Record<string, { name?: string }>;
  /** kcanotify-gamedata files/quests-jp.json, trimmed to code, name, desc, rewards, resources */
  kcanotify: Record<string, { code?: string; name?: string; desc?: string; rewards?: string; resources?: number[][] }>;
}

/**
 * The game's quest category from the number's letter (A 編成 … G 改装), past the prefixes of
 * weekly/special (W, S), seasonal (L21, 2611, L2611) and event-year (5, 7) numbers. Numbers it
 * can't read (SN06, Su01, OR2…) are left without a type rather than guessed.
 */
export function questCategory(code: string | undefined): string | undefined {
  const m = /^(?:[WS]|L\d{2}|L?\d{4}|\d)?([A-G])/.exec(code ?? "");
  return m ? String("ABCDEFG".indexOf(m[1]!) + 1) : undefined;
}

const oneLine = (s: string | undefined) => (s ?? "").replace(/<br\s*\/?>/gi, " ").trim();

export function buildQuests({ kc3_jp, kc3_scn, kcanotify }: QuestSources): MasterQuest[] {
  // quest ids only: KC3Kai's files end with an "eof" marker
  const ids = [...new Set([...Object.keys(kc3_jp), ...Object.keys(kcanotify)])]
    .filter((id) => /^\d+$/.test(id))
    .sort((a, b) => Number(a) - Number(b));
  const numberOf = (id: string) => kc3_jp[id]?.code || kcanotify[id]?.code;
  const numbers = new Set(ids.map(numberOf).filter(Boolean));
  return ids.map((id): MasterQuest => {
    const jp = kc3_jp[id] ?? {};
    const ka = kcanotify[id];
    const code = numberOf(id);
    const type = questCategory(code);
    const [materials = [], consumables = []] = ka?.resources ?? [];
    const notes = (jp.memo ?? "").replace(/<br\s*\/?>/gi, "\n").trim();
    return {
      game_id: Number(id),
      ...(code ? { wiki_id: code, label: code } : {}),
      name: jp.name || ka?.name || "",
      ...(kc3_scn[id]?.name ? { name_zh: kc3_scn[id]!.name } : {}),
      ...(type ? { type } : {}),
      // no prerequisites field: unknown, not "none" (kc_update_quests adds them for quests kcwiki lists)
      requirements_summary: oneLine(jp.desc || ka?.desc) || null,
      ...(notes ? { notes } : {}),
      ...(ka
        ? {
            rewards: {
              fuel: materials[0] ?? 0,
              ammo: materials[1] ?? 0,
              steel: materials[2] ?? 0,
              bauxite: materials[3] ?? 0,
              bucket: consumables[0] ?? 0,
              instant_construction: consumables[1] ?? 0,
              development_material: consumables[2] ?? 0,
              improvement_material: consumables[3] ?? 0,
              ...(ka.rewards ? { text: ka.rewards } : {}),
            },
          }
        : {}),
      // kcanotify's own number when it differs (seasonal "L2611B1"), unless another quest has it
      alias: ka?.code && ka.code !== code && !numbers.has(ka.code) ? [ka.code] : [],
    };
  });
}
