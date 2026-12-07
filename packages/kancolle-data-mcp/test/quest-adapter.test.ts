import { describe, expect, it } from "vitest";
import { buildQuests, questCategory } from "../src/adapters/quests.js";
import { buildIndex } from "../src/index-memory.js";
import { loadDataset } from "../src/data-loader.js";
import { kcQuestGraph } from "../src/tools.js";

describe("quest category from the quest number", () => {
  it("reads the letter past weekly, special, seasonal and event-year prefixes", () => {
    expect(["A1", "Bd1", "Cw1", "Dq2", "F144", "WA01", "SB43", "L23C8", "2611B1", "L2611C1", "5A04"].map(questCategory))
      .toEqual(["1", "2", "3", "4", "6", "1", "2", "3", "2", "3", "1"]);
  });

  it("leaves numbers it can't read without a type", () => {
    expect(["SN06", "Su01", "OR2", undefined].map(questCategory)).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("buildQuests", () => {
  const quests = buildQuests({
    kc3_jp: {
      303: { code: "Cd1", name: "「演習」で練度向上！", desc: "本日中に<br>3回「演習」を挑もう！", memo: "[獲]高速建造材x1" },
      866: { code: "2611B1", name: "季節任務" },
      622: { code: "F20", name: "機種転換" },
      623: { code: "F19", name: "機種転換" },
      505: { code: "Su01", name: "主計科任務" },
    },
    kc3_scn: { 303: { name: "“演习”练度向上！" } },
    kcanotify: {
      303: { code: "Cd1", rewards: "高速建造材", resources: [[50, 0, 50, 0], [0, 1, 0, 0]] },
      866: { code: "L2611B1", resources: [[0, 0, 0, 0], [0, 0, 0, 0]] },
      622: { code: "F19", resources: [[0, 0, 0, 0], [0, 0, 0, 0]] }, // kcanotify swaps 622/623
      623: { code: "F20", resources: [[0, 0, 0, 0], [0, 0, 0, 0]] },
    },
  });
  const byId = Object.fromEntries(quests.map((q) => [q.game_id, q]));

  it("takes numbers, names and conditions from KC3Kai, resource rewards from kcanotify", () => {
    expect(byId[303]).toMatchObject({
      wiki_id: "Cd1",
      name: "「演習」で練度向上！",
      name_zh: "“演习”练度向上！",
      type: "3",
      requirements_summary: "本日中に 3回「演習」を挑もう！",
      notes: "[獲]高速建造材x1",
      rewards: { fuel: 50, ammo: 0, steel: 50, bauxite: 0, bucket: 0, instant_construction: 1, development_material: 0, improvement_material: 0, text: "高速建造材" },
    });
    // unknown, not empty: neither source has prerequisites or structured conditions
    for (const field of ["prerequisites", "unlocks", "requirements"]) expect(byId[303]).not.toHaveProperty(field);
  });

  it("keeps kcanotify's differing number as an alias unless another quest has it", () => {
    expect(byId[866]!.alias).toEqual(["L2611B1"]);
    expect(byId[622]!.alias).toEqual([]); // F19 is 623's number
    expect(byId[623]!.alias).toEqual([]);
  });

  it("leaves rewards out for quests kcanotify doesn't have", () => {
    expect(byId[505]!.rewards).toBeUndefined();
    expect(byId[505]!.type).toBeUndefined();
  });
});

describe("a quest number two quests share", () => {
  it("is ambiguous rather than naming one of them", () => {
    process.env.KANCOLLE_DATA_SOURCE = "fixture";
    const ds = loadDataset();
    ds.quests.push({ game_id: 9001, wiki_id: "X1", name: "一つ目" }, { game_id: 9002, wiki_id: "X1", name: "二つ目" });
    const ctx = { ds, index: buildIndex(ds) };
    const graph = kcQuestGraph(ctx, { quest: "X1" });
    expect(graph.status).toBe("ambiguous");
    expect(graph.candidates?.map((c) => c.ref).sort()).toEqual(["quest:9001", "quest:9002"]);
  });
});
