// How KC3Kai's stored data maps onto SQLite tables. Field meanings follow KC3Kai's own objects
// (library/objects/Ship.js, Quest.js…) and the game API they copy them from.
import { fileURLToPath } from "node:url";
import type { Column, ColumnType, Kc3Snapshot, Schema, TableDef } from "./types.js";

type Row = Record<string, any>;

/** Game time: the servers run on JST, and daily/weekly resets follow it. */
export function jst(unixSeconds: unknown): string | null {
  if (typeof unixSeconds !== "number" || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  return new Date((unixSeconds + 9 * 3600) * 1000).toISOString().slice(0, 19).replace("T", " ");
}
const jstMs = (ms: unknown) => (typeof ms === "number" && ms > 0 ? jst(ms / 1000) : null);
const jstHour = (hour: unknown) => (typeof hour === "number" ? jst(hour * 3600) : null);

const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const at = (v: unknown, i: number) => (Array.isArray(v) ? v[i] : undefined);
const list = <T = Row>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const values = <T = Row>(v: unknown): T[] => (v && typeof v === "object" ? (Object.values(v) as T[]) : []);
// A node that starts at night (no day battle) has all of this in the night battle data instead.
const battle = (r: Row, field: string) => r.data?.[field] ?? r.yasen?.[field];
const hasNight = (r: Row) => (r.yasen && typeof r.yasen === "object" && Object.keys(r.yasen).length ? 1 : 0);

const ls = (s: Kc3Snapshot) => s.localStorage as Row;

/** The worlds' order: world 7 (南西海域) was added later and sits between 3 and 4. */
const WORLD_ORDER: Record<number, number> = { 1: 1, 2: 2, 3: 3, 7: 4, 4: 5, 5: 6, 6: 7 };

/** KC3Kai's consumables keys → the game's item ids (KC3Kai's PlayerManager.getConsumableById). */
const CONSUMABLE_IDS: Record<string, number> = {
  buckets: 1, torch: 2, devmats: 3, screws: 4, furniture200: 10, furniture400: 11, furniture700: 12,
  fuel: 31, ammo: 32, steel: 33, bauxite: 34, fcoin: 44, dockKey: 49, repairTeam: 50, repairGoddess: 51,
  furnitureFairy: 52, portExpansion: 53, mamiya: 54, ring: 55, chocolate: 56, medals: 57, blueprints: 58,
  irako: 59, presents: 60, firstClassMedals: 61, hishimochi: 62, hqPersonnel: 63, reinforceExpansion: 64,
  protoCatapult: 65, ration: 66, resupplier: 67, mackerel: 68, mackerelCan: 69, skilledCrew: 70, nEngine: 71,
  decoMaterial: 72, constCorps: 73, newAircraftBlueprint: 74, newArtilleryMaterial: 75, rationSpecial: 76,
  newAviationMaterial: 77, actionReport: 78, straitMedal: 79, xmasGiftBox: 80, shogoMedalHard: 81,
  shogoMedalNormal: 82, shogoMedalEasy: 83, shogoMedalCasual: 84, rice: 85, umeboshi: 86, nori: 87, tea: 88,
  dinnerTicket: 89, setsubunBeans: 90, emergencyRepair: 91, newRocketDevMaterial: 92, sardine: 93,
  newArmamentMaterial: 94, submarineSupplyMaterial: 95, pumpkin: 96, teruteruBouzu: 97, blueRibbon: 98,
  whiteRibbon: 99, overseaTechMaterial: 100, nightSkilledCrew: 101, airUnitRation: 102, arsenalKey: 103,
  arsenalMaterial: 104, hangarExpansion: 105,
};

function causeName(r: Row, s: Kc3Snapshot): string | null {
  const cause = /^[a-z]+/.exec(String(r.type))?.[0];
  const id = num(/\d+$/.exec(String(r.type))?.[0]);
  const n = names(s);
  if (cause === "akashi" || cause === "remodel" || cause === "dsship") return n.ship(id);
  if (cause === "rmditem") return n.gear(id);
  if (cause === "useitem") return n.item(id);
  return null;
}

/** Only the first fleet can sail as a combined fleet; the flag is the player's setting, not the sortie's. */
const combinedSortie = (r: Row) => r.fleetnum === 1 && r.combined > 0;

/** Expedition rewards: flag 4 means the item's id is given; flags 1–3 are themselves the item (buckets, burners, devmats). */
function expeditionItems(r: Row) {
  return list<number>(r.data?.api_useitem_flag).flatMap((flag, i) => {
    const got = r.data?.[`api_get_item${i + 1}`];
    if (!flag || !got) return [];
    return [{ item_id: flag === 4 ? got.api_useitem_id : flag, count: got.api_useitem_count }];
  });
}
const master = (s: Kc3Snapshot, key: string): Row[] => values(ls(s).raw?.[key]);

/** Names for the ids the tables carry, so answers can name things instead of quoting numbers. */
interface Names {
  ship(id: unknown): string | null; // mst_ship.id
  gear(id: unknown): string | null; // mst_slotitem.id
  item(id: unknown): string | null; // mst_useitem.id
  equipType(id: unknown): string | null;
  mission(id: unknown): Row | undefined; // mst_mission.id
  ownedShip(id: unknown): string | null; // ships.id
  ownedGear(id: unknown): string | null; // gears.id
}

const namesCache = new WeakMap<Kc3Snapshot, Names>();
function names(s: Kc3Snapshot): Names {
  let n = namesCache.get(s);
  if (n) return n;
  const byId = (key: string, field = "api_name") => new Map(master(s, key).map((m) => [m.api_id, m[field] as string]));
  const ship = byId("ship"), gear = byId("slotitem"), item = byId("useitem"), equipType = byId("slotitem_equiptype");
  const missions = new Map(master(s, "mission").map((m) => [m.api_id, m]));
  const ownedShip = new Map(values(ls(s).ships).map((x) => [x.rosterId, x.masterId]));
  const ownedGear = new Map(values(ls(s).gears).map((x) => [x.itemId, x.masterId]));
  const get = (map: Map<unknown, string>) => (id: unknown) => (typeof id === "number" && id > 0 ? map.get(id) ?? null : null);
  n = {
    ship: get(ship), gear: get(gear), item: get(item), equipType: get(equipType),
    mission: (id) => missions.get(id),
    ownedShip: (id) => get(ship)(ownedShip.get(id)),
    ownedGear: (id) => get(gear)(ownedGear.get(id)),
  };
  namesCache.set(s, n);
  return n;
}

/** KC3Kai's fleet snapshots, with each ship's and its equipment's names added. */
function namedFleet(fleet: unknown, s: Kc3Snapshot): unknown {
  if (!Array.isArray(fleet)) return fleet ?? null;
  const n = names(s);
  return fleet.map((ship) =>
    ship && typeof ship === "object"
      ? { name: n.ship(ship.mst_id), ...ship, equip_names: list<number>(ship.equip).map((id) => n.gear(id)) }
      : ship,
  );
}

const parseList = (v: unknown): unknown[] => {
  if (Array.isArray(v)) return v;
  try {
    const parsed = typeof v === "string" ? JSON.parse(v) : null;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};
// KC3Kai keeps every account's history in one database, each record tagged with its hq (player id);
// like KC3Kai's own pages, only the current account's is shown. Enemy fleets and stats belong to no
// account. Without the player's id there's no telling whose history it is, so none is shown.
const SHARED_STORES = new Set(["encounters", "enemy"]);
const store = (s: Kc3Snapshot, name: string): Row[] => {
  const rows = list(s.idb[name]);
  if (SHARED_STORES.has(name)) return rows;
  const hq = (s.localStorage.player as { id?: unknown } | undefined)?.id;
  return hq == null ? [] : rows.filter((r) => r.hq != null && String(r.hq) === String(hq));
};

type Spec = [name: string, type: ColumnType, description: string, value: (row: Row, s: Kc3Snapshot) => unknown];

function table<T extends Row>(name: string, description: string, source: (s: Kc3Snapshot) => Iterable<T>, spec: Spec[]): TableDef {
  return {
    name,
    description,
    columns: spec.map(([n, type, d]): Column => ({ name: n, type, description: d })),
    *rows(s) {
      for (const row of source(s)) yield spec.map(([, , , value]) => value(row, s));
    },
  };
}

const I = "INTEGER" as const;
const R = "REAL" as const;
const T = "TEXT" as const;

const DIFFICULTY = "活动难度：1 丁、2 丙、3 乙、4 甲；非活动为 0";
const RANK = "战斗评价：SS（完全胜利 S）、S、A、B、C、D、E";
const FLEET_SHAPE =
  "[{name（舰名）, mst_id（mst_ship.id）, level, morale, kyouka（近代化改修）, equip（各槽 mst_slotitem.id）, equip_names（各槽装备名）, stars（各槽改修等级）, ace（各槽熟练度）}, …]";

// ---------------------------------------------------------------- master data (the game's api_start2)

const mstShip = table("mst_ship", "舰船主数据：全部舰船，含深海栖舰（id 大于 1500）。", (s) => master(s, "ship"), [
  ["id", I, "舰娘 ID（master ID）；ships.ship_id 与掉落均引用此值", (r) => r.api_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
  ["yomi", T, "名称假名读音", (r) => r.api_yomi],
  ["stype", I, "舰种 ID；参见 mst_stype", (r) => r.api_stype],
  ["ctype", I, "舰级 ID（同级舰共用）", (r) => r.api_ctype],
  ["sort_id", I, "舰娘列表排序号", (r) => r.api_sort_id],
  ["remodel_level", I, "下次改造所需等级；无下次改造为 0 或 NULL", (r) => r.api_afterlv],
  ["remodel_to", I, "下次改造后的舰娘 ID；无下次改造为 0 或 NULL", (r) => num(r.api_aftershipid)],
  ["remodel_to_name", T, "下次改造后的舰名", (r, s) => names(s).ship(num(r.api_aftershipid))],
  ["hp", I, "基础耐久", (r) => at(r.api_taik, 0)],
  ["hp_max", I, "主数据中的耐久上限：结婚与耐久改修均无法超过此值（舰娘当前实际最大耐久见 ships.hp_max）", (r) => at(r.api_taik, 1)],
  ["firepower", I, "1 级火力", (r) => at(r.api_houg, 0)],
  ["firepower_max", I, "满近代化改修火力", (r) => at(r.api_houg, 1)],
  ["torpedo", I, "1 级雷装", (r) => at(r.api_raig, 0)],
  ["torpedo_max", I, "满近代化改修雷装", (r) => at(r.api_raig, 1)],
  ["aa", I, "1 级对空", (r) => at(r.api_tyku, 0)],
  ["aa_max", I, "满近代化改修对空", (r) => at(r.api_tyku, 1)],
  ["armor", I, "1 级装甲", (r) => at(r.api_souk, 0)],
  ["armor_max", I, "满近代化改修装甲", (r) => at(r.api_souk, 1)],
  ["luck", I, "初始运", (r) => at(r.api_luck, 0)],
  ["luck_max", I, "运上限", (r) => at(r.api_luck, 1)],
  ["speed", I, "航速：0 陆基、5 低速、10 高速、15 高速+、20 最速", (r) => r.api_soku],
  ["range", I, "射程：1 短、2 中、3 长、4 超长", (r) => r.api_leng],
  ["slots", I, "装备槽数", (r) => r.api_slot_num],
  ["plane_capacity", T, "各槽最大搭载数，JSON 数组", (r) => r.api_maxeq],
  ["fuel_max", I, "最大燃料搭载量", (r) => r.api_fuel_max],
  ["ammo_max", I, "最大弹药搭载量", (r) => r.api_bull_max],
  ["rarity", I, "稀有度，即卡面背景（api_backs）", (r) => r.api_backs],
]);

const mstStype = table("mst_stype", "舰种表（驱逐舰、轻巡洋舰等）。", (s) => master(s, "stype"), [
  ["id", I, "舰种 ID", (r) => r.api_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
]);

const mstSlotitem = table("mst_slotitem", "装备主数据，含深海装备（id 大于 1500）。", (s) => master(s, "slotitem"), [
  ["id", I, "装备 ID（master ID）；gears.gear_id 引用此值", (r) => r.api_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
  ["type", I, "装备类型（api_type[2]）；参见 mst_equiptype", (r) => at(r.api_type, 2)],
  ["type_name", T, "装备类型名称（日文）", (r, s) => names(s).equipType(at(r.api_type, 2))],
  ["icon", I, "图标类型（api_type[3]）", (r) => at(r.api_type, 3)],
  ["type_ids", T, "游戏完整的 api_type 数组，JSON", (r) => r.api_type],
  ["firepower", I, "火力", (r) => r.api_houg],
  ["torpedo", I, "雷装", (r) => r.api_raig],
  ["bombing", I, "爆装", (r) => r.api_baku],
  ["aa", I, "对空", (r) => r.api_tyku],
  ["asw", I, "对潜", (r) => r.api_tais],
  ["los", I, "索敌", (r) => r.api_saku],
  ["accuracy", I, "命中（局地战斗机为对爆）", (r) => r.api_houm],
  ["evasion", I, "回避（局地战斗机为迎击）", (r) => r.api_houk],
  ["armor", I, "装甲", (r) => r.api_souk],
  ["luck", I, "运", (r) => r.api_luck],
  ["range", I, "射程：1 短、2 中、3 长、4 超长；飞机为 0", (r) => r.api_leng],
  ["radius", I, "飞机的行动半径（基地航空队使用）；非飞机为 NULL", (r) => num(r.api_distance)],
  ["rarity", I, "稀有度", (r) => r.api_rare],
  ["scrap", T, "废弃所得资源 [燃料, 弹药, 钢材, 铝土]，JSON", (r) => r.api_broken],
]);

const mstEquiptype = table("mst_equiptype", "装备类型表（小口径主炮、舰上战斗机等）。", (s) => master(s, "slotitem_equiptype"), [
  ["id", I, "装备类型 ID；mst_slotitem.type 引用此值", (r) => r.api_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
]);

const mstMap = table("mst_map", "出击地图表，含当前活动地图。", (s) => master(s, "mapinfo"), [
  ["id", I, "地图 ID：海域 × 10 + 图号（25 表示 2-5）", (r) => r.api_id],
  ["world", I, "海域 ID", (r) => r.api_maparea_id],
  ["map", I, "海域内图号", (r) => r.api_no],
  ["name", T, "地图名称（日文）", (r) => r.api_name],
  ["operation", T, "作战名称（日文）", (r) => r.api_opetext],
  ["max_hp", I, "Boss 血条上限（适用于带 HP 槽的地图）", (r) => num(r.api_max_maphp)],
  ["required_kills", I, "所需 Boss 击破次数（适用于带击破次数槽的地图）", (r) => num(r.api_required_defeat_count)],
]);

const mstMaparea = table("mst_maparea", "海域表。", (s) => master(s, "maparea"), [
  ["id", I, "海域 ID", (r) => r.api_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
  ["event", I, "活动海域为 1", (r) => (r.api_type ? 1 : 0)],
  ["sort_order", I, "海域顺序：1、2、3、7、4、5、6；活动海域保留原 id", (r) => WORLD_ORDER[r.api_id] ?? r.api_id],
]);

const mstMission = table("mst_mission", "远征表。", (s) => master(s, "mission"), [
  ["id", I, "内部编号（api_id；KC3Kai 会将其显示在方括号内，如 E2 对应 [142]）；expeditions.mission_id 引用此值。玩家常用的远征 ID 为 code", (r) => r.api_id],
  ["code", T, "远征 ID（01–46、A1–A6、B1–B6、D1–D3、E1–E2）", (r) => r.api_disp_no],
  ["world", I, "所属海域", (r) => r.api_maparea_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
  ["minutes", I, "耗时（分钟）", (r) => r.api_time],
  ["fuel_cost", R, "每舰燃料消耗比例", (r) => r.api_use_fuel],
  ["ammo_cost", R, "每舰弹药消耗比例", (r) => r.api_use_bull],
  ["difficulty", I, "难度", (r) => r.api_difficulty],
  ["ships", I, "最少所需舰数", (r) => r.api_deck_num],
  ["reward_items", T, "可能获得的道具奖励 [[useitem ID, 数量], …]，JSON", (r) => [r.api_win_item1, r.api_win_item2]],
]);

const mstUseitem = table("mst_useitem", "道具表（高速修复材、改装设计图、勋章等）。", (s) => master(s, "useitem"), [
  ["id", I, "道具 ID", (r) => r.api_id],
  ["name", T, "名称（日文）", (r) => r.api_name],
]);

function remodelRows(s: Kc3Snapshot) {
  const ships = new Map(master(s, "ship").map((m) => [m.api_id, m]));
  return master(s, "shipupgrade").map((r) => {
    const from = ships.get(r.api_current_ship_id);
    return { ...r, _level: from && num(from.api_aftershipid) === r.api_id ? from.api_afterlv : null };
  });
}

const mstRemodel = table("mst_remodel", "改造除等级外的额外消耗：改装设计图、试制甲板用弹射器、战斗详报、各类资材。", remodelRows, [
  ["ship_id", I, "改造后舰娘 ID", (r) => r.api_id],
  ["ship", T, "改造后舰名", (r, s) => names(s).ship(r.api_id)],
  ["from_ship_id", I, "改造前舰娘 ID；改造链初始形态为 0", (r) => r.api_current_ship_id],
  ["from_ship", T, "改造前舰名", (r, s) => names(s).ship(r.api_current_ship_id)],
  ["base_ship_id", I, "改造链初始形态舰娘 ID", (r) => r.api_original_ship_id],
  ["base_ship", T, "改造链初始形态舰名", (r, s) => names(s).ship(r.api_original_ship_id)],
  ["stage", I, "游戏数据中的改造阶段编号（改造链初始形态为 0）；并非等级", (r) => r.api_upgrade_level],
  ["level", I, "所需等级：当改造前形态的下一改造目标为本舰时，取该形态的改造等级；若游戏数据中其下一形态为其他舰船，则为 NULL", (r) => r._level],
  ["blueprints", I, "所需改装设计图", (r) => r.api_drawing_count],
  ["catapults", I, "所需试制甲板用弹射器", (r) => r.api_catapult_count],
  ["action_reports", I, "所需战斗详报", (r) => r.api_report_count],
  ["aviation_materials", I, "所需新型航空兵装资材", (r) => r.api_aviation_mat_count],
  ["armament_materials", I, "所需新型兵装资材", (r) => r.api_arms_mat_count],
  ["overseas_tech", I, "所需海外舰最新技术", (r) => r.api_tech_count],
  ["boilers", I, "所需新型高温高压缶", (r) => r.api_boiler_count ?? 0],
]);

// ---------------------------------------------------------------- current state (localStorage)

function shipRows(s: Kc3Snapshot) {
  const ships = new Map(master(s, "ship").map((m) => [m.api_id, m]));
  const types = new Map(master(s, "stype").map((t) => [t.api_id, t.api_name]));
  const where = new Map<number, [fleet: number, position: number]>();
  for (const fleet of list(ls(s).fleets))
    list<number>(fleet.ships).forEach((id, i) => id > 0 && where.set(id, [fleet.fleetId, i + 1]));
  return values(ls(s).ships).map((ship) => {
    const m = ships.get(ship.masterId) ?? {};
    return { ...ship, _name: m.api_name, _stype: m.api_stype, _stypeName: types.get(m.api_stype), _fleet: where.get(ship.rosterId) };
  });
}

const ships = table("ships", "提督当前持有的舰娘。各项属性含装备加成。", shipRows, [
  ["id", I, "舰娘 ID：账号创建以来获得的第几艘舰娘（KC3Kai 称其为 ID）", (r) => r.rosterId],
  ["ship_id", I, "舰娘 ID（master ID）；参见 mst_ship", (r) => r.masterId],
  ["name", T, "名称（日文）", (r) => r._name],
  ["stype", I, "舰种 ID；参见 mst_stype", (r) => r._stype],
  ["stype_name", T, "舰种名称（日文）", (r) => r._stypeName],
  ["level", I, "等级", (r) => r.level],
  ["exp", I, "累计经验", (r) => at(r.exp, 0)],
  ["exp_to_next", I, "距下一级所需经验", (r) => at(r.exp, 1)],
  ["hp", I, "当前耐久", (r) => at(r.hp, 0)],
  ["hp_max", I, "最大耐久", (r) => at(r.hp, 1)],
  ["firepower", I, "火力", (r) => at(r.fp, 0)],
  ["firepower_max", I, "满近代化改修火力（不含装备）", (r) => at(r.fp, 1)],
  ["torpedo", I, "雷装", (r) => at(r.tp, 0)],
  ["torpedo_max", I, "满近代化改修雷装（不含装备）", (r) => at(r.tp, 1)],
  ["aa", I, "对空", (r) => at(r.aa, 0)],
  ["aa_max", I, "满近代化改修对空（不含装备）", (r) => at(r.aa, 1)],
  ["armor", I, "装甲", (r) => at(r.ar, 0)],
  ["armor_max", I, "满近代化改修装甲（不含装备）", (r) => at(r.ar, 1)],
  ["evasion", I, "回避", (r) => at(r.ev, 0)],
  ["asw", I, "对潜", (r) => at(r.as, 0)],
  ["los", I, "索敌", (r) => at(r.ls, 0)],
  ["luck", I, "运", (r) => at(r.lk, 0)],
  ["luck_max", I, "运上限", (r) => at(r.lk, 1)],
  ["speed", I, "航速：5 低速、10 高速、15 高速+、20 最速", (r) => r.speed],
  ["range", I, "射程：1 短、2 中、3 长、4 超长", (r) => r.range],
  ["morale", I, "士气（cond）：49 为通常，50 及以上为闪，低于 30 为疲劳", (r) => r.morale],
  ["fuel", I, "剩余燃料", (r) => r.fuel],
  ["ammo", I, "剩余弹药", (r) => r.ammo],
  ["locked", I, "已锁定为 1", (r) => r.lock],
  ["event_tag", I, "活动出击札；无则为 0", (r) => r.sally],
  ["fleet", I, "所在舰队（1–4）；未编入为 NULL", (r) => r._fleet?.[0]],
  ["fleet_position", I, "舰队内顺位（1 为旗舰）", (r) => r._fleet?.[1]],
  ["slots", I, "装备槽数", (r) => r.slotnum],
  ["equipment", T, "各普通槽装备，按 gears.id 记录（-1 为空），JSON", (r) => list<number>(r.items).slice(0, r.slotnum ?? 5)],
  ["equipment_names", T, "各普通槽装备名，JSON（空槽为 null）", (r, s) => list<number>(r.items).slice(0, r.slotnum ?? 5).map((id) => names(s).ownedGear(id))],
  ["reinforce_slot", I, "增设槽装备，按 gears.id 记录；0 为未开放，-1 为空", (r) => r.ex_item],
  ["reinforce_name", T, "增设槽装备名；无则为 NULL", (r, s) => names(s).ownedGear(r.ex_item)],
  ["planes", T, "各槽当前搭载数，JSON", (r) => list<number>(r.slots).slice(0, r.slotnum ?? 5)],
  ["modernization", T, "近代化改修加成 [火力, 雷装, 对空, 装甲, 运, 耐久, 对潜]，JSON", (r) => r.mod],
  ["repair_minutes", I, "入渠修满所需时间（分钟）；无伤为 0", (r) => Math.round((num(at(r.repair, 0)) ?? 0) / 60000)],
]);

function gearRows(s: Kc3Snapshot) {
  const gears = new Map(master(s, "slotitem").map((m) => [m.api_id, m]));
  const types = new Map(master(s, "slotitem_equiptype").map((t) => [t.api_id, t.api_name]));
  const holder = new Map<number, string>();
  for (const ship of values(ls(s).ships)) {
    for (const id of list<number>(ship.items)) if (id > 0) holder.set(id, `ship:${ship.rosterId}`);
    if (ship.ex_item > 0) holder.set(ship.ex_item, `ship:${ship.rosterId}`);
  }
  for (const base of list(ls(s).bases))
    for (const plane of list(base.planes)) if (plane.api_slotid > 0) holder.set(plane.api_slotid, `base:${base.map}-${base.rid}`);
  return values(ls(s).gears).map((gear) => {
    const m = gears.get(gear.masterId) ?? {};
    const type = at(m.api_type, 2);
    // only planes have a combat radius; the game sends no proficiency for an untrained one
    const plane = typeof m.api_distance === "number";
    return { ...gear, _name: m.api_name, _type: type, _typeName: types.get(type), _holder: holder.get(gear.itemId), _plane: plane };
  });
}

const gears = table("gears", "提督当前持有的装备。", gearRows, [
  ["id", I, "装备 ID：账号创建以来获得的第几件装备；ships.equipment 引用此值", (r) => r.itemId],
  ["gear_id", I, "装备 ID（master ID）；参见 mst_slotitem", (r) => r.masterId],
  ["name", T, "名称（日文）", (r) => r._name],
  ["type", I, "装备类型 ID；参见 mst_equiptype", (r) => r._type],
  ["type_name", T, "装备类型名称（日文）", (r) => r._typeName],
  ["improvement", I, "改修等级（★），0–10", (r) => r.stars],
  ["proficiency", I, "飞机熟练度 0–7（7 为 >>）；非飞机为 NULL", (r) => (r._plane ? Math.max(r.ace ?? 0, 0) : null)],
  ["locked", I, "已锁定为 1", (r) => r.lock],
  ["equipped_ship", I, "配备该装备的舰娘（ships.id）；未装备为 NULL", (r) => (r._holder?.startsWith("ship:") ? Number(r._holder.slice(5)) : null)],
  ["equipped_ship_name", T, "配备该装备的舰名", (r, s) => (r._holder?.startsWith("ship:") ? names(s).ownedShip(Number(r._holder.slice(5))) : null)],
  ["land_base", T, "配置该装备的基地航空队，格式为 \"world-base\"（如 \"6-1\"）；未配置为 NULL", (r) => (r._holder?.startsWith("base:") ? r._holder.slice(5) : null)],
]);

const fleets = table("fleets", "提督的舰队编成。", (s) => list(ls(s).fleets), [
  ["id", I, "舰队编号 1–4", (r) => r.fleetId],
  ["name", T, "舰队名称", (r) => r.name],
  ["ships", T, "按顺位排列的舰娘，以 ships.id 记录（-1 为空），JSON", (r) => r.ships],
  ["ship_names", T, "按顺位排列的舰名（空位为 null），JSON", (r, s) => list<number>(r.ships).map((id) => (id > 0 ? names(s).ownedShip(id) : null))],
  ["expedition_id", I, "正在执行的远征（mst_mission.id）；无则为 0", (r) => at(r.mission, 1)],
  ["expedition", T, "正在执行的远征 ID 与名称（如 \"B1 南西方面航空偵察作戦\"）；无则为 NULL", (r, s) => { const m = names(s).mission(at(r.mission, 1)); return m ? `${m.api_disp_no} ${m.api_name}` : null; }],
  ["expedition_returns", T, "远征归来时间，JST", (r) => jstMs(at(r.mission, 2))],
  ["fast", I, "全队均为高速及以上时为 1", (r) => (r.fastFleet ? 1 : 0)],
  ["min_speed", I, "队中最慢舰娘的航速", (r) => r.minSpeed],
]);

const landBases = table("land_base_squadrons", "基地航空队中队，每中队 1 行。", (s) =>
  list(ls(s).bases).flatMap((base) => list(base.planes).map((plane) => ({ ...plane, _base: base }))), [
  ["world", I, "航空队所属海域", (r) => r._base.map],
  ["base", I, "该海域内的航空队编号", (r) => r._base.rid],
  ["base_name", T, "航空队名称", (r) => r._base.name],
  ["action", I, "行动指令：0 待机、1 出击、2 防空、3 退避、4 休息", (r) => r._base.action],
  ["radius", I, "行动半径", (r) => r._base.range],
  ["squadron", I, "中队编号 1–4", (r) => r.api_squadron_id],
  ["gear", I, "所配置飞机的 gears.id；空位为 0", (r) => r.api_slotid],
  ["gear_name", T, "所配置飞机名称；空位为 NULL", (r, s) => names(s).ownedGear(r.api_slotid)],
  ["planes", I, "当前机数", (r) => r.api_count],
  ["planes_max", I, "满编机数", (r) => r.api_max_count],
  ["condition", I, "1 通常、2 疲劳、3 重度疲劳", (r) => r.api_cond],
]);

const quests = table("quests", "KC3Kai 在任务列表中记录到的任务，附任务编号与名称。", (s) => values(ls(s).quests).filter((q) => q.id > 0), [
  ["id", I, "任务 ID（api_no）", (r) => r.id],
  ["code", T, "任务编号（Bd1、B176 等），采用 kcwiki 与 KC3Kai 写法；两者均未收录时为 NULL", (r, s) => s.questInfo[r.id]?.code ?? null],
  ["name", T, "名称（日文）", (r, s) => s.questInfo[r.id]?.name ?? null],
  ["name_zh", T, "中文名称，取自 kcwiki 或 KC3Kai 译文", (r, s) => s.questInfo[r.id]?.nameZh ?? null],
  ["status", I, "1 未接取、2 进行中、3 已完成待领奖", (r) => r.status],
  ["progress", I, "进度：0 不足 50%、1 达 50% 及以上、2 达 80% 及以上", (r) => r.progress],
  ["period", I, "1 日常、2 周常、3 月常、4 单次、5 其他（季常、年常等）", (r) => r.type],
  ["label", I, "任务标签：1 单次、2 日常、3 周常、6 月常、7 其他、101–112 年常（按月份）", (r) => r.label],
  ["rewards", T, "奖励资源 [燃料, 弹药, 钢材, 铝土]，JSON", (r) => r.materials],
  ["tracking", T, "KC3Kai 自维护的进度计数 [[已完成, 目标], …]，JSON；未追踪该任务时为 NULL", (r) => (Array.isArray(r.tracking) ? r.tracking : null)],
]);

const maps = table("maps", "地图攻略进度。", (s) => values(ls(s).maps), [
  ["id", I, "地图 ID：海域 × 10 + 图号；参见 mst_map", (r) => r.id],
  ["map", T, "地图编号，格式为海域-图号（如 \"2-5\"；活动图如 \"60-1\"）", (r) => `${Math.floor(r.id / 10)}-${r.id % 10}`],
  ["cleared", I, "已通关为 1", (r) => r.clear],
  ["kind", T, "single（无血条）、multiple（击破次数）、gauge-hp 或 gauge-tp", (r) => r.kind],
  ["kills", I, "当前 Boss 击破次数（击破次数槽）", (r) => num(r.kills)],
  ["kills_needed", I, "清空所需 Boss 击破次数", (r) => num(r.killsRequired)],
  ["gauge_hp", I, "当前剩余血量（适用于 HP 与 TP 槽）", (r) => num(r.curhp)],
  ["gauge_max", I, "满血条数值（适用于 HP 与 TP 槽）", (r) => num(r.maxhp)],
  ["gauge_number", I, "当前处于该海域的第几段血条", (r) => num(r.gaugeNum)],
  ["difficulty", I, DIFFICULTY, (r) => num(r.difficulty)],
]);

const player = table("player", "提督档案，仅 1 行。", (s) => (ls(s).player ? [ls(s).player as Row] : []), [
  ["id", T, "提督 ID", (r) => r.id],
  ["name", T, "提督名", (r) => r.name],
  ["level", I, "司令部等级", (r) => r.level],
  ["rank", T, "军衔", (r) => r.rank],
  ["server", I, "所属服务器编号", (r) => r.server],
  ["last_port", T, "KC3Kai 最后一次记录的返回母港时间，JST", (r) => jst(r.lastPortTime)],
  ["fuel", I, "当时的燃料", (r) => at(r.lastMaterial, 0)],
  ["ammo", I, "当时的弹药", (r) => at(r.lastMaterial, 1)],
  ["steel", I, "当时的钢材", (r) => at(r.lastMaterial, 2)],
  ["bauxite", I, "当时的铝土", (r) => at(r.lastMaterial, 3)],
  ["ship_slots", I, "舰娘保有上限", (r) => r.shipSlots],
  ["gear_slots", I, "装备保有上限", (r) => r.gearSlots],
  ["fleet_slots", I, "已开放舰队数", (r) => r.fleetSlots],
  ["repair_docks", I, "已开放入渠位", (r) => r.repairSlots],
  ["construction_docks", I, "已开放建造位", (r) => r.buildSlots],
]);

const consumables = table("consumables", "提督持有的道具与资材，按 KC3Kai 键名记录（水桶、开发资材、螺丝、改装设计图等）。", (s) =>
  Object.entries((ls(s).consumables ?? {}) as Row).map(([name, count]) => ({ name, count })), [
  ["name", T, "KC3Kai 中的道具键名", (r) => r.name],
  ["item_id", I, "道具 ID（mst_useitem.id）；少数非游戏内道具的 KC3Kai 计数项为 NULL", (r) => CONSUMABLE_IDS[r.name] ?? null],
  ["item_name", T, "名称（日文）", (r, s) => names(s).item(CONSUMABLE_IDS[r.name])],
  ["count", I, "持有数量", (r) => r.count],
]);

function repairRows(s: Kc3Snapshot) {
  const owned = new Map(values(ls(s).ships).map((ship) => [ship.rosterId, ship]));
  const names = new Map(master(s, "ship").map((m) => [m.api_id, m.api_name]));
  return list(ls(s).dockingShips).map((dock) => ({ ...dock, _name: names.get(owned.get(dock.id)?.masterId) }));
}

const repairDocks = table("repair_docks", "正在入渠的舰娘，截至 KC3Kai 最近一次记录入渠位时。", repairRows, [
  ["ship", I, "入渠舰娘的 ships.id", (r) => r.id],
  ["name", T, "名称（日文）", (r) => r._name],
  ["completes", T, "入渠完成时间，JST", (r) => jstMs(r.completeTime)],
]);

const constructionDocks = table("construction_docks", "建造位，截至 KC3Kai 最近一次记录建造位时。", (s) => list(ls(s).buildingShips), [
  ["dock", I, "渠位编号", (r) => r.num],
  ["state", I, "-1 未开放、0 空闲、2 建造中、3 已完成待领取", (r) => r.state],
  ["ship_id", I, "正在建造的舰娘（mst_ship.id）；空闲时为 NULL", (r) => (r.id > 0 ? r.id : null)],
  ["ship_name", T, "名称（日文）", (r, s) => names(s).ship(r.id)],
  ["completes", T, "建造完成时间，JST", (r) => jstMs(r.completeTime)],
  ["large", I, "大型舰建造为 1", (r) => (r.lsc ? 1 : 0)],
]);

// ---------------------------------------------------------------- history (IndexedDB)

const sorties = table("sorties", "出击记录，每次出击 1 行；各战详情见 battles（battles.sortie_id）。", (s) => store(s, "sortie"), [
  ["id", I, "出击 ID", (r) => r.id],
  ["time", T, "出击时间，JST", (r) => jst(r.time)],
  ["world", I, "海域编号", (r) => r.world],
  ["map", I, "图号", (r) => r.mapnum],
  ["map_id", I, "地图 ID（海域 × 10 + 图号）；参见 mst_map", (r) => r.world * 10 + r.mapnum],
  ["difficulty", I, DIFFICULTY, (r) => r.diff],
  ["fleet", I, "出击舰队（1–4）", (r) => r.fleetnum],
  ["combined", I, "联合舰队：0 无、1 空母机动部队、2 水上打击部队、3 输送护卫部队", (r) => (combinedSortie(r) ? r.combined : 0)],
  ["ships", T, `出击时的舰队编成（联合舰队为主力舰队）：${FLEET_SHAPE}，JSON`, (r, s) => namedFleet(r[`fleet${r.fleetnum}`], s)],
  ["escort", T, "联合舰队的护卫舰队，结构同上，JSON；非联合舰队为 NULL", (r, s) => (combinedSortie(r) ? namedFleet(r.fleet2, s) : null)],
  ["node_support", T, "派出的道中支援舰队，结构同上，JSON；无则为 NULL", (r, s) => (r.support1 > 0 ? namedFleet(r[`fleet${r.support1}`], s) : null)],
  ["boss_support", T, "派出的决战支援舰队，结构同上，JSON；无则为 NULL", (r, s) => (r.support2 > 0 ? namedFleet(r[`fleet${r.support2}`], s) : null)],
  ["land_bases", T, "派出的基地航空队：[{rid, action, planes: [{name, mst_id, count, stars, ace}]}]，JSON", (r, s) => list(r.lbas).map((base) => ({ ...base, planes: list(base.planes).map((p) => ({ name: names(s).gear(p.mst_id), ...p })) }))],
  ["nodes", T, "经过的点位：[{id（点位编号）, type, desc}]，JSON", (r) => r.nodes],
]);

const battles = table("battles", "出击中的战斗记录，每个战斗点 1 行。", (s) => store(s, "battle"), [
  ["sortie_id", I, "sorties.id", (r) => r.sortie_id],
  ["node", I, "海域内的点位编号", (r) => r.node],
  ["time", T, "战斗时间，JST", (r) => jst(r.time)],
  ["boss", I, "Boss 点为 1", (r) => (r.boss ? 1 : 0)],
  ["rank", T, RANK, (r) => r.rating],
  ["drop_ship_id", I, "掉落舰娘（mst_ship.id）；无则为 NULL", (r) => (r.drop > 0 ? r.drop : null)],
  ["drop_ship", T, "掉落舰名；无则为 NULL", (r, s) => names(s).ship(r.drop)],
  ["drop_item_id", I, "掉落道具（mst_useitem.id）；无则为 NULL", (r) => (r.useitem > 0 ? r.useitem : null)],
  ["drop_item", T, "掉落道具名称；无则为 NULL", (r, s) => names(s).item(r.useitem)],
  ["night", I, "进入夜战为 1", hasNight],
  ["mvp", T, "各舰队 MVP 顺位，JSON", (r) => r.mvp],
  ["base_exp", I, "基础经验", (r) => r.baseEXP],
  ["hq_exp", I, "司令部经验", (r) => r.hqEXP],
  ["formation", T, "[我方阵型, 敌方阵型, 交战形态]，JSON。阵型：1 单纵阵、2 复纵阵、3 轮形阵、4 梯形阵、5 单横阵、6 警戒阵、11–14 联合舰队警戒航行序列。交战形态：1 同航战、2 反航战、3 T 字有利、4 T 字不利", (r) => battle(r, "api_formation")],
  ["enemy_ships", T, "敌方舰船（按 mst_ship.id），JSON", (r) => battle(r, "api_ship_ke")],
  ["enemy_names", T, "敌方舰名，JSON", (r, s) => list<number>(battle(r, "api_ship_ke")).map((id) => names(s).ship(id))],
  ["enemy_escort", T, "敌方为联合舰队时的护卫舰队（按 mst_ship.id），JSON", (r) => battle(r, "api_ship_ke_combined")],
  ["enemy_escort_names", T, "敌方护卫舰队舰名，JSON；敌方非联合舰队为 NULL", (r, s) => { const ids = battle(r, "api_ship_ke_combined"); return Array.isArray(ids) ? ids.map((id) => names(s).ship(id)) : null; }],
  ["hp_before", T, "开战前我方舰娘耐久，JSON", (r) => battle(r, "api_f_nowhps")],
  ["day", T, "游戏原始昼战完整数据，JSON（体积较大）", (r) => r.data],
  ["night_data", T, "游戏原始夜战完整数据，JSON（体积较大）", (r) => (hasNight(r) ? r.yasen : null)],
]);

const expeditions = table("expeditions", "远征结果记录。", (s) => store(s, "expedition"), [
  ["time", T, "舰队归来时间，JST", (r) => jst(r.time)],
  ["mission_id", I, "mst_mission.id", (r) => r.mission],
  ["code", T, "远征 ID（01、A1、B1 等）", (r, s) => names(s).mission(r.mission)?.api_disp_no ?? null],
  ["mission", T, "远征名称", (r, s) => names(s).mission(r.mission)?.api_name ?? null],
  ["fleet", I, "派出舰队（2–4）", (r) => r.fleetN],
  ["result", I, "0 失败、1 成功、2 大成功", (r) => r.data?.api_clear_result],
  ["fuel", I, "获得燃料", (r) => at(r.data?.api_get_material, 0)],
  ["ammo", I, "获得弹药", (r) => at(r.data?.api_get_material, 1)],
  ["steel", I, "获得钢材", (r) => at(r.data?.api_get_material, 2)],
  ["bauxite", I, "获得铝土", (r) => at(r.data?.api_get_material, 3)],
  ["items", T, "获得道具 [{item_id（mst_useitem.id）, name, count}]，JSON", (r, s) => expeditionItems(r).map((i) => ({ item_id: i.item_id, name: names(s).item(i.item_id), count: i.count }))],
  ["hq_exp", I, "司令部经验", (r) => r.admiralXP],
  ["ships", T, `派出舰娘：${FLEET_SHAPE}，JSON`, (r, s) => namedFleet(r.fleet, s)],
]);

const pvp = table("pvp", "演习（PvP）记录。", (s) => store(s, "pvp"), [
  ["time", T, "战斗时间，JST", (r) => jst(r.time)],
  ["rank", T, RANK, (r) => r.rating],
  ["base_exp", I, "基础经验", (r) => r.baseEXP],
  ["mvp", T, "MVP 顺位，JSON", (r) => r.mvp],
  ["fleet", T, `我方舰娘：${FLEET_SHAPE}，JSON`, (r, s) => namedFleet(r.fleet, s)],
  ["enemy_ships", T, "对手舰娘（按 mst_ship.id），JSON", (r) => battle(r, "api_ship_ke")],
  ["enemy_names", T, "对手舰名，JSON", (r, s) => list<number>(battle(r, "api_ship_ke")).map((id) => names(s).ship(id))],
  ["night", I, "进入夜战为 1", hasNight],
]);

const RESOURCES: [name: string, description: string][] = [
  ["fuel", "燃料"],
  ["ammo", "弹药"],
  ["steel", "钢材"],
  ["bauxite", "铝土"],
  ["instant_construction", "高速建造材（喷火）"],
  ["buckets", "高速修复材（水桶）"],
  ["devmats", "开发资材"],
  ["screws", "改修资材（螺丝）"],
];

const resourceLog = table("resource_log", "按 KC3Kai 归类的资源变动，按小时与原因汇总；负值为消耗。", (s) => store(s, "navaloverall"), [
  ["time", T, "发生时段，JST（整点起始时间）", (r) => jstHour(r.hour)],
  ["cause", T, "变动原因：regen（自然恢复）、sortie（出击）、pvp（演习）、exped（远征）、quest（任务奖励）、lbas（基地航空队）、akashi（明石泊地修理）、rmditem（装备改修）、remodel（改造）、crship（建造）、critem（开发）、dsship / dsitem（解体舰娘/废弃装备）、useitem（使用道具）。入渠所用水桶计入该舰娘上一次出击或演习", (r) => /^[a-z]+/.exec(String(r.type))?.[0] ?? null],
  ["cause_id", I, "原因关联编号：出击 ID（sortie）、演习次数（pvp）、KC3Kai 远征记录 ID（exped）、任务 ID（quest）、海域编号（lbas）、修理舰娘 ID（akashi）、改修装备 ID（rmditem）、改造后舰娘 ID（remodel）、建造位编号（crship）、解体舰娘 ID（dsship）、使用道具 ID（useitem）；无则为 NULL", (r) => num(/\d+$/.exec(String(r.type))?.[0])],
  ["cause_name", T, "cause_id 所指对象的名称：akashi、remodel、dsship 为舰名，rmditem 为装备名，useitem 为道具名；其他原因为 NULL", causeName],
  ...RESOURCES.map(([name, description], i): Spec => [name, I, description, (r) => at(r.data, i)]),
]);

const hourly = (name: string, description: string, source: string, spec: Spec[]) =>
  table(name, description, (s) => store(s, source), [["time", T, "快照整点时间，JST", (r) => jstHour(r.hour)], ...spec]);

const resourcesHourly = hourly("resources_hourly", "持有资源快照，游玩期间每小时记录 1 次。", "resource", [
  ["fuel", I, "燃料", (r) => r.rsc1],
  ["ammo", I, "弹药", (r) => r.rsc2],
  ["steel", I, "钢材", (r) => r.rsc3],
  ["bauxite", I, "铝土", (r) => r.rsc4],
]);

const itemsHourly = hourly("items_hourly", "水桶等资材持有快照，游玩期间每小时记录 1 次。", "useitem", [
  ["instant_construction", I, "高速建造材（喷火）", (r) => r.torch],
  ["buckets", I, "高速修复材（水桶）", (r) => r.bucket],
  ["devmats", I, "开发资材", (r) => r.devmat],
  ["screws", I, "改修资材（螺丝）", (r) => r.screw],
]);

const hqExpHourly = hourly("hq_exp_hourly", "司令部经验与等级快照，游玩期间每小时记录 1 次。", "experience", [
  ["exp", I, "司令部经验", (r) => r.exp],
  ["level", I, "司令部等级", (r) => r.level],
]);

const constructions = table("constructions", "舰娘建造记录，含普通建造与大型舰建造。", (s) => [
  ...store(s, "build").map((r) => ({ ...r, _large: 0 })),
  ...store(s, "lsc").map((r) => ({ ...r, _large: 1 })),
], [
  ["time", T, "建造时间，JST", (r) => jst(r.time)],
  ["large", I, "大型舰建造为 1", (r) => r._large],
  ["flagship_id", I, "秘书舰（mst_ship.id）", (r) => r.flag],
  ["flagship", T, "秘书舰舰名", (r, s) => names(s).ship(r.flag)],
  ["fuel", I, "消耗燃料", (r) => num(r.rsc1)],
  ["ammo", I, "消耗弹药", (r) => num(r.rsc2)],
  ["steel", I, "消耗钢材", (r) => num(r.rsc3)],
  ["bauxite", I, "消耗铝土", (r) => num(r.rsc4)],
  ["devmats", I, "消耗开发资材（仅大型舰建造）", (r) => num(r.devmat)],
  ["result_ship_id", I, "建造所得舰娘（mst_ship.id）", (r) => r.result],
  ["result_ship", T, "建造所得舰名", (r, s) => names(s).ship(r.result)],
]);

const developments = table("developments", "装备开发记录。", (s) => store(s, "develop"), [
  ["time", T, "开发时间，JST", (r) => jst(r.time)],
  ["flagship_id", I, "秘书舰（mst_ship.id）", (r) => r.flag],
  ["flagship", T, "秘书舰舰名", (r, s) => names(s).ship(r.flag)],
  ["fuel", I, "消耗燃料", (r) => num(r.rsc1)],
  ["ammo", I, "消耗弹药", (r) => num(r.rsc2)],
  ["steel", I, "消耗钢材", (r) => num(r.rsc3)],
  ["bauxite", I, "消耗铝土", (r) => num(r.rsc4)],
  ["result_gear_id", I, "开发所得装备（mst_slotitem.id）；失败为 NULL", (r) => (r.result > 0 ? r.result : null)],
  ["result_gear", T, "开发所得装备名；失败为 NULL", (r, s) => names(s).gear(r.result)],
]);

const encounters = table("encounters", "遭遇过的敌方舰队，每个点位每种编成 1 行。", (s) => store(s, "encounters"), [
  ["world", I, "海域编号", (r) => r.world],
  ["map", I, "图号", (r) => r.map],
  ["difficulty", I, DIFFICULTY, (r) => r.diff],
  ["node", I, "点位编号", (r) => r.node],
  ["formation", I, "敌方阵型（编码同 battles.formation）", (r) => r.form],
  ["enemy_ships", T, "敌方舰船（按 mst_ship.id），JSON", (r) => r.ke],
  ["enemy_names", T, "敌方舰名，JSON", (r, s) => parseList(r.ke).map((id) => names(s).ship(id))],
  ["fleet_name", T, "敌方舰队名称（日文）", (r) => r.name],
  ["base_exp", I, "击败所得基础经验", (r) => r.exp],
  ["count", I, "遭遇次数", (r) => r.count ?? 1],
]);

const enemies = table("enemies", "战斗中观测到的深海栖舰属性。", (s) => store(s, "enemy"), [
  ["id", I, "mst_ship.id", (r) => r.id],
  ["name", T, "名称（日文）", (r, s) => names(s).ship(r.id)],
  ["hp", I, "耐久", (r) => r.hp],
  ["firepower", I, "火力", (r) => r.fp],
  ["torpedo", I, "雷装", (r) => r.tp],
  ["aa", I, "对空", (r) => r.aa],
  ["armor", I, "装甲", (r) => r.ar],
  ["equipment", T, "装备列表（按 mst_slotitem.id），JSON", (r) => [r.eq1, r.eq2, r.eq3, r.eq4].filter((e) => e > 0)],
  ["equipment_names", T, "装备名列表，JSON", (r, s) => [r.eq1, r.eq2, r.eq3, r.eq4].filter((e) => e > 0).map((id) => names(s).gear(id))],
]);

export const schema: Schema = {
  source: fileURLToPath(import.meta.url),
  tables: [
    player, ships, gears, fleets, landBases, quests, maps, consumables, repairDocks, constructionDocks,
    sorties, battles, expeditions, pvp, constructions, developments, encounters, enemies,
    resourceLog, resourcesHourly, itemsHourly, hqExpHourly,
    mstShip, mstStype, mstSlotitem, mstEquiptype, mstMap, mstMaparea, mstMission, mstUseitem, mstRemodel,
  ],
  views: [
    {
      name: "battle_log",
      description: "战斗记录，附带出击地图、难度与掉落舰娘名称。",
      sql: `SELECT b.time, s.world || '-' || s.map AS map, s.difficulty, b.node, b.boss, b.rank,
              b.drop_ship_id, d.name AS drop_ship, b.sortie_id
            FROM battles b JOIN sorties s ON s.id = b.sortie_id LEFT JOIN mst_ship d ON d.id = b.drop_ship_id`,
    },
    {
      name: "expedition_log",
      description: "远征结果，附带远征编号与名称。",
      sql: `SELECT e.time, m.code, m.name, e.fleet, e.result, e.fuel, e.ammo, e.steel, e.bauxite, e.items
            FROM expeditions e LEFT JOIN mst_mission m ON m.id = e.mission_id`,
    },
  ],
};
