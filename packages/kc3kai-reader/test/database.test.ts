import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildDatabase, ensureDatabase } from "../src/build.js";
import { PortableDataError, type Environment } from "../src/locate.js";
import { formatTsv, MultipleStatementsError, NotReadOnlyError, runQuery } from "../src/query.js";
import { jst, schema } from "../src/schema.js";
import { extensionFolder, KCWIKI_URLS, updateKcwikiQuests } from "../src/quests.js";
import { Kc3NotFoundError, readSnapshot } from "../src/snapshot.js";
import { tempDir, writeDameconData, type FakeKc3 } from "./fixtures.js";

const EXTENSION = "kgkoahdpkeagchfclnfehajfnjaiabpi";

const kc3: FakeKc3 = {
  extensionId: EXTENSION,
  stores: {
    sortie: [
      { id: 7, world: 2, mapnum: 5, diff: 0, fleetnum: 1, combined: 0, fleet1: [{ mst_id: 1, level: 99 }], time: 1796280000, nodes: [{ id: 3 }] },
      // the third fleet sent, with node support from the fourth; combined is the player's setting, not this sortie's
      { id: 8, world: 5, mapnum: 5, diff: 0, fleetnum: 3, combined: 1, support1: 4, support2: 0, fleet1: [{ mst_id: 1 }], fleet2: [{ mst_id: 2 }], fleet3: [{ mst_id: 3 }], fleet4: [{ mst_id: 4 }], time: 1796290000 },
    ],
    expedition: [{ mission: 2, fleetN: 2, time: 1796280000, data: { api_clear_result: 1, api_get_material: [0, 100, 30, 0], api_useitem_flag: [1, 4], api_get_item1: { api_useitem_id: -1, api_useitem_count: 2 }, api_get_item2: { api_useitem_id: 10, api_useitem_count: 1 } } }],
    battle: [
      { sortie_id: 7, node: 3, rating: "S", drop: 1, boss: false, time: 1796280100, data: { api_formation: [1, 2, 3], api_ship_ke: [1501] }, yasen: {} },
      { sortie_id: 7, node: 9, rating: "A", drop: 0, boss: true, time: 1796280200, data: {}, yasen: { api_hougeki: [] } },
    ],
    navaloverall: [{ hour: 498966, type: "sortie7", data: [-100, -80, 0, -5, 0, -1, 0, 0] }],
  },
  questLang: {
    jp: { 201: { code: "Bd1", name: "敵艦隊を撃破せよ！" }, 967: { code: "B176", name: "海上護衛！ヒ船団を護り抜け！" } },
    scn: { 201: { name: "击破敌舰队！" } },
  },
  localStorage: {
    raw: {
      ship: { 1: { api_id: 1, api_name: "睦月", api_stype: 2, api_houg: [6, 29] }, 1501: { api_id: 1501, api_name: "駆逐イ級", api_stype: 2 } },
      stype: { 2: { api_id: 2, api_name: "駆逐艦" } },
      slotitem: {
        41: { api_id: 41, api_name: "九三式水中聴音機", api_type: [1, 2, 14, 18, 0] },
        168: { api_id: 168, api_name: "九六式陸攻", api_type: [21, 38, 47, 37, 0], api_distance: 8 },
      },
      slotitem_equiptype: { 14: { api_id: 14, api_name: "ソナー" }, 47: { api_id: 47, api_name: "陸上攻撃機" } },
    },
    ships: { x10: { rosterId: 10, masterId: 1, level: 99, fp: [40, 49], items: [100, -1, -1, -1, -1], ex_item: 101, slotnum: 2, repair: [3_600_000, 10, 20] } },
    gears: { x100: { itemId: 100, masterId: 41, stars: 4, lock: 1, ace: -1 }, x101: { itemId: 101, masterId: 41, stars: 0, lock: 0, ace: -1 }, x102: { itemId: 102, masterId: 168, stars: 0, lock: 0, ace: 3 }, x103: { itemId: 103, masterId: 168, stars: 0, lock: 0, ace: -1 } },
    fleets: [{ fleetId: 1, name: "主力", ships: [-1, 10, -1, -1, -1, -1], mission: [0, 0, 0, 0] }],
    bases: [{ map: 6, rid: 1, name: "第一", action: 1, range: 7, planes: [{ api_squadron_id: 1, api_slotid: 102, api_count: 18, api_max_count: 18, api_cond: 1 }] }],
    player: { id: "1", name: "提督", level: 120, lastPortTime: 1796280933, lastMaterial: [1, 2, 3, 4] },
    quests: { q0: { id: 0 }, q201: { id: 201, status: 2, progress: 1, type: 1, label: 2, tracking: false } },
    consumables: { buckets: 300, newArmamentMaterial: 9, somethingNew: 1 },
    dockingShips: [{ id: 10, completeTime: 1796290000000 }],
    buildingShips: [{ num: 1, state: 2, id: 1, completeTime: 1796290000000, lsc: false }, { num: 2, state: 0, id: 0, completeTime: 0, lsc: false }],
  },
};

// KC3Kai tags each account's records with its hq (the player's id)
for (const [name, rows] of Object.entries(kc3.stores)) kc3.stores[name] = rows.map((r) => ({ hq: "1", ...(r as object) }));

function setup() {
  const home = tempDir();
  const appData = path.join(home, ".config", "Damecon");
  writeDameconData(appData, kc3);
  const environment: Environment = { platform: "linux", home, env: {} };
  return { home, appData, environment };
}

describe("finding KC3Kai's data", () => {
  it("uses Damecon's default data folder", () => {
    const { appData, environment } = setup();
    const snapshot = readSnapshot({ environment });
    expect(snapshot.source.dataDir).toBe(appData);
    expect(snapshot.source.extensionId).toBe(EXTENSION);
    expect(snapshot.idb.battle).toHaveLength(2);
    expect((snapshot.localStorage.player as { name: string }).name).toBe("提督");
  });

  it("follows data-location.json to a custom folder", () => {
    const { appData, home, environment } = setup();
    const custom = path.join(home, "elsewhere");
    writeDameconData(custom, { ...kc3, localStorage: { ...kc3.localStorage, player: { name: "custom" } } });
    // the custom folder's files are newer, but the locator is what makes it a candidate
    fs.writeFileSync(path.join(appData, "data-location.json"), JSON.stringify({ location: "custom", customPath: custom }));
    const snapshot = readSnapshot({ environment });
    expect(snapshot.source.dataDir).toBe(custom);
    expect(snapshot.source.via).toContain("custom");
  });

  it("asks for the folder when Damecon keeps its data beside the app", () => {
    const { appData, environment } = setup();
    fs.writeFileSync(path.join(appData, "data-location.json"), JSON.stringify({ location: "appdir" }));
    expect(() => readSnapshot({ environment })).toThrow(PortableDataError);
    expect(readSnapshot({ environment, dataDir: appData }).source.via).toBe("--data-dir");
  });

  it("doesn't let a newer default folder win over the custom folder Damecon uses", () => {
    const { appData, home, environment } = setup();
    const custom = path.join(home, "elsewhere");
    writeDameconData(custom, kc3);
    fs.writeFileSync(path.join(appData, "data-location.json"), JSON.stringify({ location: "custom", customPath: custom }));
    const later = new Date(Date.now() + 60_000);
    const idb = path.join(appData, "userdata", "IndexedDB", `chrome-extension_${EXTENSION}_0.indexeddb.leveldb`, "000003.log");
    fs.utimesSync(idb, later, later);
    expect(readSnapshot({ environment }).source.dataDir).toBe(custom);
  });

  it("prefers an explicit folder", () => {
    const { environment } = setup();
    const other = tempDir();
    writeDameconData(other, kc3);
    expect(readSnapshot({ environment, dataDir: other }).source.via).toBe("--data-dir");
    expect(readSnapshot({ environment: { ...environment, env: { KC3KAI_DATA_DIR: other } } }).source.via).toBe("KC3KAI_DATA_DIR");
  });

  it("reports where it looked when there's nothing", () => {
    const environment: Environment = { platform: "linux", home: tempDir(), env: {} };
    expect(() => readSnapshot({ environment })).toThrow(Kc3NotFoundError);
  });
});

describe("quest numbers and names", () => {
  it("prefer kcwiki's download, falling back to the data KC3Kai comes with", async () => {
    const { environment } = setup();
    expect(readSnapshot({ environment }).questInfo[201]).toEqual({ code: "Bd1", name: "敵艦隊を撃破せよ！", nameZh: "击破敌舰队！" });
    const pages: Record<string, unknown> = {
      [KCWIKI_URLS[0]!]: { 201: { code: "Bd1", name: "击破敌舰队！（kcwiki）" } },
      [KCWIKI_URLS[1]!]: { 1172: { code: "F144", name: "夜战突击装备强化【I】" } },
    };
    const fakeFetch = (async (url: string) => new Response(JSON.stringify(pages[url]))) as typeof fetch;
    expect(await updateKcwikiQuests(environment, fakeFetch)).toBe(2);
    const { questInfo, source } = readSnapshot({ environment });
    expect(questInfo[201]).toEqual({ code: "Bd1", name: "敵艦隊を撃破せよ！", nameZh: "击破敌舰队！（kcwiki）" });
    expect(questInfo[1172]).toEqual({ code: "F144", nameZh: "夜战突击装备强化【I】" });
    expect(source.questData).toEqual(["KC3Kai 35.8.2", expect.stringMatching(/^kcwiki /)]);
  });

  it("keeps the old download when kcwiki can't be reached", async () => {
    const { environment } = setup();
    const failing = (async () => new Response("", { status: 503 })) as typeof fetch;
    await expect(updateKcwikiQuests(environment, failing)).rejects.toThrow(/503/);
    expect(readSnapshot({ environment }).source.questData).toEqual(["KC3Kai 35.8.2"]);
  });

  it("finds the extension folder from a manifest key, as Damecon pins KC3Kai's id", () => {
    const dataDir = tempDir();
    const folder = path.join(dataDir, "extensions", "kc3kai-release");
    fs.mkdirSync(folder, { recursive: true });
    // the public key Damecon pins for KC3Kai's release channel
    const key = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAztgbAuwyyqbqBFsg1kYcjsGQP6r+fr91xSJz7NmgjGErdL58FgTYZ36K1SCsbRhZ2FKQnuRWx3ZPIBW2dwILQC+dRFvmOi2GWCqXgGb2EPPIHp0KSI1lAj7jgPliW9ujivWf7lbs5bo+0aZp7aRUcIX96nUAntR1aLbaIfQL7batiFxM9bxrtxEY6eXjpr/tYNHPtEUqn4iULT7GGBCDqeWzyv1Z5knUsqVfvgLkoRRqjSYaSFZbmBDqt4/HisfP3C+/Fm3eyqEZ/G/ciI3yA+Ve1FZ+k0I3fKta3tI9bKt+d6Ax3hApuTjpLGG/TQYjL1leEsvCnh9VaIlfZRRDsQIDAQAB";
    fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ key }));
    expect(extensionFolder(dataDir, "kgkoahdpkeagchfclnfehajfnjaiabpi")).toBe(folder);
    expect(extensionFolder(dataDir, "mmeejfmkimhkcalaljbdflgbnpgmnpad")).toBeNull();
  });
});

describe("the SQLite database", () => {
  function build() {
    const { environment } = setup();
    const file = path.join(tempDir(), "kc3.sqlite");
    const result = buildDatabase(readSnapshot({ environment }), schema, file);
    return { file, result, environment };
  }
  const query = (file: string, sql: string, limit = 50) => runQuery(file, sql, limit);

  it("builds every table without errors", () => {
    const { result } = build();
    expect(result.failed).toEqual([]);
    expect(result.counts.ships).toBe(1);
    expect(result.counts.battles).toBe(2);
  });

  it("joins names, fleets and holders into current state", () => {
    const { file } = build();
    expect(query(file, "SELECT name, stype_name, fleet, fleet_position, firepower, firepower_max, repair_minutes, equipment FROM ships").rows).toEqual([
      ["睦月", "駆逐艦", 1, 2, 40, 49, 60, "[100,-1]"],
    ]);
    expect(query(file, "SELECT id, type_name, improvement, proficiency, equipped_ship, land_base FROM gears ORDER BY id").rows).toEqual([
      [100, "ソナー", 4, null, 10, null],
      [101, "ソナー", 0, null, 10, null],
      [102, "陸上攻撃機", 0, 3, null, "6-1"],
      [103, "陸上攻撃機", 0, 0, null, null], // an untrained plane, not "not a plane"
    ]);
    expect(query(file, "SELECT id, code, name, name_zh, tracking FROM quests").rows).toEqual([[201, "Bd1", "敵艦隊を撃破せよ！", "击破敌舰队！", null]]); // KC3Kai's quest data
    expect(query(file, "SELECT equipment_names, reinforce_name FROM ships").rows).toEqual([['["九三式水中聴音機",null]', "九三式水中聴音機"]]);
    expect(query(file, "SELECT id, equipped_ship_name, gear_name FROM gears g LEFT JOIN land_base_squadrons b ON b.gear = g.id ORDER BY id").rows).toEqual([
      [100, "睦月", null],
      [101, "睦月", null],
      [102, null, "九六式陸攻"],
      [103, null, null],
    ]);
    expect(query(file, "SELECT ship_names FROM fleets").rows).toEqual([['[null,"睦月",null,null,null,null]']]);
    expect(query(file, "SELECT name, item_id FROM consumables ORDER BY name").rows).toEqual([
      ["buckets", 1],
      ["newArmamentMaterial", 94],
      ["somethingNew", null],
    ]);
    expect(query(file, "SELECT ship, name, completes FROM repair_docks").rows).toEqual([[10, "睦月", jst(1796290000)]]);
    expect(query(file, "SELECT dock, state, ship_id, large FROM construction_docks").rows).toEqual([[1, 2, 1, 0], [2, 0, null, 0]]);
  });

  it("stores times in JST and history with its links", () => {
    const { file } = build();
    expect(jst(0)).toBeNull();
    expect(query(file, "SELECT time FROM sorties WHERE id = 7").rows).toEqual([[jst(1796280000)]]);
    expect(jst(1796280000)).toBe("2026-12-03 15:40:00");
    expect(query(file, "SELECT map, node, boss, rank, drop_ship FROM battle_log ORDER BY node").rows).toEqual([
      ["2-5", 3, 0, "S", "睦月"],
      ["2-5", 9, 1, "A", null],
    ]);
    expect(query(file, "SELECT night, json_extract(formation, '$[2]') FROM battles ORDER BY node").rows).toEqual([[0, 3], [1, null]]);
    expect(query(file, "SELECT cause, cause_id, fuel, buckets FROM resource_log").rows).toEqual([["sortie", 7, -100, -1]]);
    expect(query(file, "SELECT id, fleet, combined, ships, escort, node_support, boss_support FROM sorties ORDER BY id").rows).toEqual([
      [7, 1, 0, '[{"name":"睦月","mst_id":1,"level":99,"equip_names":[]}]', null, null, null],
      [8, 3, 0, '[{"name":null,"mst_id":3,"equip_names":[]}]', null, '[{"name":null,"mst_id":4,"equip_names":[]}]', null],
    ]);
    expect(query(file, "SELECT items FROM expeditions").rows).toEqual([['[{"item_id":1,"name":null,"count":2},{"item_id":10,"name":null,"count":1}]']]);
    expect(query(file, "SELECT node, drop_ship, enemy_names FROM battles ORDER BY node").rows).toEqual([[3, "睦月", '["駆逐イ級"]'], [9, null, "[]"]]);
  });

  it("shows only the current account's history, as KC3Kai does", () => {
    const { environment } = setup();
    const dir = tempDir();
    const tagged = (hq: string) => (r: object) => ({ ...r, hq });
    writeDameconData(dir, {
      ...kc3,
      stores: {
        ...kc3.stores,
        sortie: [...kc3.stores.sortie!.map(tagged("1")), { ...kc3.stores.sortie![0]!, id: 9, hq: "2" }, { ...kc3.stores.sortie![0]!, id: 10, hq: undefined }],
        encounters: [{ world: 2, map: 5, node: 3 }],
      },
    });
    const file = path.join(tempDir(), "kc3.sqlite");
    buildDatabase(readSnapshot({ environment, dataDir: dir }), schema, file);
    expect(query(file, "SELECT id FROM sorties ORDER BY id").rows).toEqual([[7], [8]]);
    expect(query(file, "SELECT count(*) FROM encounters").rows).toEqual([[1]]);
  });

  it("runs one statement and refuses more", () => {
    const { file } = build();
    expect(() => query(file, "SELECT 1; SELECT 2")).toThrow(MultipleStatementsError);
    expect(query(file, "SELECT ';'; -- trailing notes are fine").rows).toEqual([[";"]]);
  });

  it("notes when the player's id can't be read", () => {
    const { environment } = setup();
    const dir = tempDir();
    writeDameconData(dir, { ...kc3, localStorage: {} });
    const file = path.join(tempDir(), "kc3.sqlite");
    buildDatabase(readSnapshot({ environment, dataDir: dir }), schema, file);
    expect(query(file, "SELECT value FROM _meta WHERE key = 'accountUnknown'").rows).toEqual([["1"]]);
    expect(query(file, "SELECT count(*) FROM sorties").rows).toEqual([[0]]); // whose history it is can't be told
    expect(query(build().file, "SELECT value FROM _meta WHERE key = 'accountUnknown'").rows).toEqual([[""]]);
  });

  it("refuses anything but a query", () => {
    const { file } = build();
    const elsewhere = path.join(tempDir(), "copy.db");
    for (const sql of ["DELETE FROM ships", "CREATE TABLE x (a)", `VACUUM INTO '${elsewhere}'`, `ATTACH '${file}' AS other`, "PRAGMA writable_schema = 1"])
      expect(() => query(file, sql), sql).toThrow(NotReadOnlyError);
    expect(fs.existsSync(elsewhere)).toBe(false);
    expect(() => query(file, "WITH x AS (SELECT 1) DELETE FROM ships")).toThrow(); // starts as a query, still can't write
    expect(query(file, "-- how many\n/* ships */ SELECT count(*) FROM ships").rows).toEqual([[1]]);
  });

  it("stops at the row limit and says so", () => {
    const { file } = build();
    const result = query(file, "SELECT value FROM json_each('[1,2,3,4,5]')", 3);
    expect(result.rows).toEqual([[1], [2], [3]]);
    expect(result.truncated).toBe(true);
    expect(formatTsv(result).split("\n")).toEqual(["value", "1", "2", "3"]);
  });

  it("shortens long cells and escapes tabs and newlines in text output", () => {
    const tsv = formatTsv({ columns: ["a", "b"], rows: [["x".repeat(400), "1\t2\n3"]], truncated: false });
    const [, row] = tsv.split("\n");
    expect(row).toContain("…(+100)");
    expect(row!.endsWith("1\\t2\\n3")).toBe(true);
  });

  it("reuses the cached database until KC3Kai's files change, then replaces it", () => {
    const { environment, appData } = setup();
    const cacheDir = tempDir();
    const first = ensureDatabase({ schema, environment, cacheDir });
    expect(first.rebuilt).toBe(true);
    expect(ensureDatabase({ schema, environment, cacheDir })).toEqual({ path: first.path, rebuilt: false });
    const log = path.join(appData, "userdata", "Local Storage", "leveldb", "000003.log");
    fs.utimesSync(log, new Date(), new Date(Date.now() + 5000));
    const second = ensureDatabase({ schema, environment, cacheDir });
    expect(second.rebuilt).toBe(true);
    expect(second.path).not.toBe(first.path);
    expect(fs.readdirSync(cacheDir)).toEqual([path.basename(second.path)]); // the old one is cleaned up
  });

  it("keeps the record of tables that failed to build", () => {
    const { environment } = setup();
    // fails after writing a row, so the rollback has something to undo
    const broken = { ...schema, tables: [...schema.tables, { name: "broken", description: "", columns: [{ name: "a", type: "TEXT" as const, description: "" }], *rows() { yield ["written"]; throw new Error("boom"); } }] };
    const { path: file, build } = ensureDatabase({ schema: broken, environment, cacheDir: tempDir() });
    expect(build?.failed).toEqual([{ table: "broken", reason: "boom" }]);
    expect(JSON.parse(query(file, "SELECT value FROM _meta WHERE key = 'failed'").rows[0]![0] as string)).toEqual([{ table: "broken", reason: "boom" }]);
    expect(query(file, "SELECT count(*) FROM broken").rows).toEqual([[0]]);
  });
});
