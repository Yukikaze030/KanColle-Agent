#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { loadDataset } from "./data-loader.js";
import { loadImprovementData } from "./improvement-data.js";
import { buildIndex } from "./index-memory.js";
import {
  kcDataStatus,
  kcUpdateQuests,
  kcAirPower,
  kcMapGuide,
  kcEquipmentRules,
  kcImprovement,
  kcGet,
  kcQuestGraph,
  kcQuestProgress,
  kcQuery,
  kcSearch,
  kcShipRemodel,
  type ToolContext,
} from "./tools.js";

function toText(data: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

function createServer(ctx: ToolContext): McpServer {
  const server = new McpServer({
    name: "kancolle-data-mcp",
    version: "1.0.0",
  });

  server.tool(
    "kc_search",
    "Search ships/equipment/quests/expeditions/maps/useitems by name, alias, wiki id, game id, or ref. Returns small hit list (ref/name/type/score), not full entities.",
    {
      query: z.string().describe("Name, alias, wiki id, game id, or canonical ref"),
      limit: z.number().int().min(1).max(10).optional().describe("Default 5, max 10"),
      types: z
        .array(z.enum(["ship", "equipment", "quest", "expedition", "map", "item"]))
        .optional(),
    },
    async (args) => toText(kcSearch(ctx, args)),
  );

  server.tool(
    "kc_get",
    "Fetch one master entity by canonical ref (ship:N, equipment:N, quest:N, expedition:N, map:A-M, item:N). Optional include: remodel|graph|all. For quests, returns partial with unknown fields in missing (e.g. quest_prerequisites, rewards).",
    {
      ref: z.string(),
      include: z.array(z.string()).optional(),
    },
    async (args) => toText(kcGet(ctx, args)),
  );

  server.tool(
    "kc_query",
    "Structured filter over entity type with fields/limit/cursor. Use for lists like 轻巡 or firepower>=10 equipment.",
    {
      entity: z.enum(["ship", "equipment", "quest", "expedition", "map", "item"]),
      filters: z.record(z.unknown()).optional(),
      fields: z.array(z.string()).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
    },
    async (args) => toText(kcQuery(ctx, args)),
  );

  server.tool(
    "kc_quest_graph",
    "Quest prerequisite/unlock graph (id/name/relations only, not full quest bodies). Returns partial with missing: quest_prerequisites until kcwiki's quest list is downloaded via kc_update_quests, prerequisites_unlisted if a quest on the chain isn't in kcwiki's list, or unresolved_prerequisites if a prerequisite number matches no quest.",
    {
      quest: z.string().describe("quest ref, game id, wiki id (B128), or name"),
      direction: z.enum(["up", "down", "both"]).optional(),
      depth: z.number().int().min(1).max(5).optional(),
    },
    async (args) => toText(kcQuestGraph(ctx, args)),
  );

  server.tool(
    "kc_quest_progress",
    "Annotate a target quest's full prerequisite chain with compact Poi quest states. Ancestors of visible quests are inferred completed; missing ones remain unknown. Returns partial with missing: quest_prerequisites until kcwiki's quest list is downloaded via kc_update_quests, prerequisites_unlisted if a quest on the chain isn't in kcwiki's list, or unresolved_prerequisites if a prerequisite number matches no quest.",
    {
      quest: z.string().describe("quest ref, game id, wiki id, or exact name"),
      player_states: z.object({
        available: z.array(z.number().int().positive()).max(500).optional(),
        active: z.array(z.number().int().positive()).max(500).optional(),
        claimable: z.array(z.number().int().positive()).max(500).optional(),
        observed_completed: z.array(z.number().int().positive()).max(500).optional(),
      }).optional(),
    },
    async (args) => toText(kcQuestProgress(ctx, args)),
  );

  server.tool(
    "kc_ship_remodel",
    "Directed ship remodel transitions with required level, resource/item/equipment costs, provenance keys, and missing fields. Default scope=next returns only outgoing costs; scope=family includes all related conversions. Costs are per edge; partial is not free. Resolve source URLs via kc_data_status.",
    {
      ship: z.string(),
      scope: z.enum(["next", "family"]).optional(),
    },
    async (args) => toText(kcShipRemodel(ctx, args)),
  );

  server.tool(
    "kc_equipment_rules",
    "Check if a ship can equip a category/equipment (mode=check), or list who can equip (mode=who). Rules computed inside MCP.",
    {
      ship: z.string().optional(),
      equipment: z.string().optional(),
      category: z.string().optional(),
      mode: z.enum(["check", "who"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async (args) => toText(kcEquipmentRules(ctx, args)),
  );

  server.tool(
    "kc_improvement",
    "Query WhoCallsTheFleet daily improvement schedules and costs. Assistant ships are matched by exact master ship ID/remodel form; 金剛 and 金剛改二 are never treated as the same ship. Defaults to today's Tokyo weekday.",
    {
      equipment: z.string().optional().describe("Exact equipment name, ID, or equipment:N ref"),
      equipment_ids: z.array(z.number().int().positive()).max(300).optional()
        .describe("Optional owned equipment master IDs from Poi"),
      assistant_ship: z.string().optional()
        .describe("One exact remodel form, such as ship:149 or 金剛改二; never a ship family"),
      owned_ship_ids: z.array(z.number().int().positive()).max(1000).optional()
        .describe("Optional owned ship master IDs from Poi; filters to usable exact assistant forms"),
      weekday: z.number().int().min(0).max(6).optional().describe("Tokyo weekday: 0=Sun ... 6=Sat"),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Calendar date interpreted in Asia/Tokyo"),
      all_days: z.boolean().optional().describe("Ignore weekday and return the weekly schedule"),
      include_costs: z.boolean().optional().describe("Default true"),
      limit: z.number().int().min(1).max(200).optional().describe("Default 50"),
    },
    async (args) => toText(kcImprovement(ctx, args)),
  );

  server.tool(
    "kc_map_guide",
    "Read selected modules from a normal-map guide. With no modules, returns metadata and available module keys/titles only; never returns the whole guide implicitly.",
    {
      map: z.string().regex(/^\d+-\d+$/),
      modules: z.array(z.enum(["overview", "routing", "enemy", "air-los", "bonus", "fleets", "quests", "notes"])).max(8).optional(),
    },
    async (args) => toText(kcMapGuide(ctx, args)),
  );

  server.tool(
    "kc_air_power",
    "Calculate pre-loss main-fleet air power from exact equipment, slot size, improvement, and proficiency. Returns a range when internal proficiency is unknown; does not model land bases or route losses.",
    {
      slots: z.array(z.object({
        equipment: z.string().describe("Exact equipment name or equipment:N ref"),
        planes: z.number().int().min(0),
        improvement: z.number().int().min(0).max(10).optional(),
        proficiency: z.number().int().min(0).max(7).optional(),
        internal_proficiency: z.number().int().min(0).max(120).optional(),
      })).min(1).max(24),
      target_air_power: z.number().int().min(0).optional(),
    },
    async (args) => toText(kcAirPower(ctx, args)),
  );

  server.tool(
    "kc_data_status",
    "Dataset version, commit, load time, counts, capabilities, and active kcwiki quest list (quest_overlay). Use to check staleness before claiming 'new quest not found'.",
    {},
    async () => toText(kcDataStatus(ctx)),
  );

  server.tool(
    "kc_update_quests",
    "Download kcwiki's quest list (prerequisites, current quest numbers, Chinese names) and reload quest data; takes effect immediately. Call when kc_quest_graph or kc_quest_progress returns partial (missing quest_prerequisites), or when a new quest isn't found and kc_data_status.quest_overlay is null or stale. Requires network access.",
    {},
    async () => toText(await kcUpdateQuests(ctx)),
  );

  return server;
}

export async function main(): Promise<void> {
  const ds = loadDataset();
  const index = buildIndex(ds);
  const improvements = loadImprovementData();
  const ctx: ToolContext = { ds, index, improvements };
  const server = createServer(ctx);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `kancolle-data-mcp ready: ships=${ds.counts.ships} equipment=${ds.counts.equipment} quests=${ds.counts.quests}`,
  );
}

const isDirect = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect || process.env.KANCOLLE_DATA_MCP_FORCE_START === "1") {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { createServer };
