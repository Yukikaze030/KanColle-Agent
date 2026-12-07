---
name: kc3kai
description: 从 Damecon 中的 KC3Kai 读取提督当前舰娘、装备、舰队、任务、资源及历史记录（出击、战斗、掉落、远征、演习、资源变动）；未连接 Poi MCP 时查玩家事实，所有历史记录查询均使用本 Skill。
---

# KC3Kai 数据（Damecon）

以只读方式将 Damecon 数据文件夹中 KC3Kai 保存的数据导入 SQLite 并执行 SQL 查询。涵盖 Poi MCP 提供的玩家状态（入渠与建造位以 KC3Kai 最近一次记录为准），以及 Poi 不保存的历史记录。

## 运行方式

在仓库根目录执行（需 Node 22.16 及以上；Damecon 可保持打开）：

- `npm run -s kc3 -- status`：查看数据来源、KC3Kai 最近一次记录母港的时间（当前状态截至此时）、历史数据最近写入时间及各表行数。
- `npm run -s kc3 -- schema` 列出所有表；`npm run -s kc3 -- schema <table…>` 查看字段及取值含义。编写不确定的 SQL 前先查表结构。
- `npm run -s kc3 -- query "<SQL>"`：执行单条只读 SQLite 语句。输出为含表头的制表符分隔文本，默认 50 行（`--limit` 上限 500），长单元格会截断（`--full` 显示完整内容）。长 SQL 可传 `-` 并通过管道输入。
- `npm run -s kc3 -- update-quests`：下载 kcwiki 任务表（需联网），为最新任务补全任务编号与中文名；当任务缺少编号或名称时执行。

## 规则

- 数据为 KC3Kai 上次保存的快照，非实时状态。涉及当前状态（耐久、士气、舰队、资源、入渠/建造位）时，先通过 `status` 或 `player.last_port` 核对最近一次母港记录时间，若非近期数据须注明该时间。若 `status` 提示无法读取更新的 KC3Kai 存储，须说明当前数据可能偏旧。
- 时间均为游戏时钟 JST（日常任务于 05:00 JST 重置）。当前 JST 时间为 `datetime('now', '+9 hours')`。
- 名称为日文原名。多数 ID 列旁均附有名称列（`drop_ship`、`equipment_names`、`ship_names`、`expedition` 等），舰队快照亦含 `name` 与 `equip_names`：回复时应给出名称，而非裸 ID。任务见 `quests.code`、`name`（日文）与 `name_zh`，按 `kancolle-main` 要求书写；若任务缺少编号或名称，运行 `update-quests` 或查 kcwiki。
- 远征：玩家常用的远征 ID 为 `mst_mission.code`（01、A1、B1 等），而非 `mst_mission.id`。`mst_mission.difficulty` 为 KC3Kai 显示的数值（1–9），保持数字即可，不要转换为字母。
- 列出海域以及按海域分组的地图或远征时，按 1、2、3、7、4、5、6 的顺序排列（`ORDER BY mst_maparea.sort_order`）。
- `ships.id` 与 `gears.id` 为账号创建以来获得的第几艘舰娘/第几件装备（KC3Kai 称其为 ID）；`ship_id`、`gear_id` 及其他 `*_ship_id` / `*_gear_id` 列为 master ID（`mst_ship`、`mst_slotitem`），与 Data MCP 的 `ship:ID`、`equipment:ID` 一致。
- 无结果不等于 0。空结果代表 KC3Kai 无记录：历史仅从当前 Damecon 安装 KC3Kai 后开始；历史表与 KC3Kai 自身页面一致，仅含当前登录账号的记录（不含同一 KC3Kai 下其他账号的记录）；`quests` 仅含 KC3Kai 在任务列表见过的任务。应如实说明，不得报告为 0。
- 改造形态仍须按 `kancolle-main` 要求用 Data MCP 核实；`mst_ship.remodel_to` 与 `mst_remodel` 可用于交叉核对。
- 优先在 SQL 内聚合，不拉取整表。JSON 列可用 `json_extract`、`json_each` 和 `json_array_length` 解析。
- `battles.day` 与 `battles.night_data` 存有游戏原始战斗数据，仅在分析单场特定战斗时读取。
- 全程只读：不可修改数据库，也不会触碰游戏本体。

## 与其他 Skill 中 Poi 工具的对应

| Poi | kc3 |
|---|---|
| `poi_status`、`poi_get_overview` | `status`；`player`（资源、船位/装备位、上次母港时间） |
| `poi_get_fleets` | `fleets`、`ships`（`fleet`、`fleet_position`、`equipment`、`reinforce_slot`）关联 `gears` |
| `poi_query_ships` | `ships` |
| `poi_query_equipment`（聚合） | `gears` 按 `gear_id` / `name` 分组 |
| `poi_query_fleet_assets` | `ships` 与 `gears` 按 `stype` / `type` 筛选 |
| `poi_get_inventory` | `consumables`；基础资源在 `player` |
| `poi_get_quests` | `quests` |
| `poi_get_operations` | `fleets`（远征）；`repair_docks`、`construction_docks`；`sorties` 与 `battles` 的最新记录 |

## 示例

近 30 天各海域 Boss 战斗结果与掉落：

```sql
SELECT map, count(*) AS runs, round(avg(rank IN ('S', 'SS')), 2) AS s_rate,
       group_concat(DISTINCT drop_ship) AS drops
FROM battle_log
WHERE boss = 1 AND time >= datetime('now', '+9 hours', '-30 days')
GROUP BY map ORDER BY runs DESC;
```

按顺序列出某舰队成员及装备：

```sql
SELECT s.fleet_position, s.name, s.level, g.name AS gear, g.improvement
FROM ships s, json_each(s.equipment) e
LEFT JOIN gears g ON g.id = e.value
WHERE s.fleet = 1
ORDER BY s.fleet_position, e.key;
```

同类装备的持有数、在用数与最高改修值：

```sql
SELECT name, count(*) AS total,
       sum(equipped_ship IS NOT NULL OR land_base IS NOT NULL) AS in_use,
       max(improvement) AS best
FROM gears WHERE type_name = 'ソナー'
GROUP BY name ORDER BY total DESC;
```

按原因统计每日资源收支：

```sql
SELECT substr(time, 1, 10) AS day, cause,
       sum(fuel) AS fuel, sum(ammo) AS ammo, sum(steel) AS steel, sum(bauxite) AS bauxite
FROM resource_log
WHERE time >= datetime('now', '+9 hours', '-7 days')
GROUP BY day, cause ORDER BY day, cause;
```

远征收益统计：

```sql
SELECT code, name, count(*) AS runs, round(avg(result = 2), 2) AS great_rate,
       sum(fuel) AS fuel, sum(ammo) AS ammo, sum(steel) AS steel, sum(bauxite) AS bauxite
FROM expedition_log GROUP BY code ORDER BY runs DESC;
```

已达下一改造等级的舰娘（含改二 ↔ 改二乙等可来回切换的转换改造；图纸等改造消耗查 `mst_remodel`）：

```sql
SELECT s.name, s.level, m.remodel_level, n.name AS next
FROM ships s
JOIN mst_ship m ON m.id = s.ship_id
JOIN mst_ship n ON n.id = m.remodel_to
WHERE m.remodel_level > 0 AND s.level >= m.remodel_level
ORDER BY s.level DESC;
```
