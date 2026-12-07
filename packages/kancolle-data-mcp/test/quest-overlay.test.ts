import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MasterQuest } from "@kancolle-agent/shared";
import { applyKcwikiQuests } from "../src/quest-overlay.js";
import { loadDataset } from "../src/data-loader.js";
import { buildIndex } from "../src/index-memory.js";
import { kcDataStatus, kcGet, kcQuestGraph, kcQuestProgress, kcUpdateQuests } from "../src/tools.js";
import { KCWIKI_URLS } from "../src/quest-overlay.js";

// as the committed data has them: no prerequisites until kcwiki's list adds them
const quest = (game_id: number, wiki_id: string, alias: string[] = []): MasterQuest =>
  ({ game_id, wiki_id, label: wiki_id, name: `q${game_id}`, alias });

describe("applyKcwikiQuests", () => {
  const base = [quest(101, "A1"), quest(102, "A2"), quest(326, "Cs7"), quest(622, "F20"), quest(623, "F19"), quest(866, "2611B1", ["L2611B1"]), quest(505, "Su01")];
  const { quests, status } = applyKcwikiQuests(base, {
    downloaded_at: "2026-12-03T00:00:00.000Z",
    quests: {
      101: { code: "A1", name: "编成", pre: [] },
      102: { code: "A2", name: "编成2", pre: ["A1", "A2"] },
      326: { code: "Cs5", name: "夏季大演习", pre: ["A2", "Z9"] },
      622: { code: "F19", pre: [] }, // the two numbers swapped
      623: { code: "F20", pre: [] },
      866: { code: "2611B1", pre: ["F19"] },
      901: { code: "B999", name: "新任务", pre: ["Cs5"] }, // newer than the committed data
      902: { code: "X1", pre: [] },
      903: { code: "X1", pre: [] }, // two quests with one number
      904: { code: "X2", pre: ["X1"] },
    },
  });
  const byId = Object.fromEntries(quests.map((q) => [q.game_id, q]));

  it("takes kcwiki's numbers and Chinese names, keeping the old number as an alias", () => {
    expect(byId[326]).toMatchObject({ wiki_id: "Cs5", label: "Cs5", name_zh: "夏季大演习", alias: ["Cs7"] });
    expect(byId[866]!.alias).toEqual(["L2611B1"]);
  });

  it("drops an old number that is now another quest's", () => {
    expect([byId[622]!.wiki_id, byId[623]!.wiki_id]).toEqual(["F19", "F20"]);
    expect([byId[622]!.alias, byId[623]!.alias]).toEqual([[], []]);
  });

  it("resolves prerequisites by kcwiki's numbers and reports the ones it can't", () => {
    expect(byId[102]!.prerequisites).toEqual([101]); // not itself
    expect(byId[326]).toMatchObject({ prerequisites: [102], unresolved_prerequisites: ["Z9"] });
    expect(byId[866]!.prerequisites).toEqual([622]);
    expect(byId[101]!.unlocks).toEqual([102]);
    expect(byId[326]!.unlocks).toEqual([901]);
  });

  it("adds quests the committed data doesn't have yet", () => {
    expect(byId[901]).toMatchObject({ wiki_id: "B999", name: "新任务", name_zh: "新任务", prerequisites: [326] });
  });

  it("leaves the prerequisites of quests kcwiki doesn't list unknown", () => {
    expect(byId[505]).not.toHaveProperty("prerequisites");
    expect(byId[101]!.prerequisites).toEqual([]);
  });

  it("leaves a number two quests share unresolved rather than picking one", () => {
    expect(byId[904]).toMatchObject({ prerequisites: [], unresolved_prerequisites: ["X1"] });
  });

  it("counts what it applied", () => {
    expect(status).toEqual({ downloaded_at: "2026-12-03T00:00:00.000Z", quests: 10, prerequisites: 4, unresolved: 2 });
  });
});

describe("the official dataset with a kcwiki quest list", () => {
  const officialPath = join(process.cwd(), "data", "official", "dataset.json");
  let dir: string | undefined;
  afterEach(() => {
    delete process.env.KANCOLLE_QUEST_OVERLAY_PATH;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("has prerequisites and reports where they came from", () => {
    if (!existsSync(officialPath)) return;
    dir = mkdtempSync(join(tmpdir(), "kcwiki-"));
    const file = join(dir, "kcwiki-quests.json");
    writeFileSync(file, JSON.stringify({ downloaded_at: "2026-12-03T00:00:00.000Z", quests: { 966: { code: "B175", pre: [] }, 967: { code: "B176", pre: ["B175"] } } }));
    process.env.KANCOLLE_DATA_SOURCE = "official";
    process.env.KANCOLLE_QUEST_OVERLAY_PATH = file;
    const ds = loadDataset();
    const ctx = { ds, index: buildIndex(ds) };
    expect(ds.capabilities).toContain("quest_prerequisites");
    const graph = kcQuestGraph(ctx, { quest: "B176", direction: "up" });
    expect(graph.status).toBe("ok");
    expect(graph.data?.nodes.map((n) => n.wiki_id)).toEqual(["B176", "B175"]);
    expect((kcDataStatus(ctx).data as { quest_overlay: unknown }).quest_overlay).toMatchObject({ source: file, quests: 2, prerequisites: 1 });
    // a quest the list doesn't include: its prerequisites are unknown, not none
    const unlisted = kcQuestGraph(ctx, { quest: "quest:101", direction: "up" });
    expect(unlisted).toMatchObject({ status: "partial", missing: ["prerequisites_unlisted"] });
    expect(unlisted.data?.nodes[0]?.prerequisites_unknown).toBe(true);
    expect(kcGet(ctx, { ref: "quest:101" }).missing).toContain("prerequisites_unlisted");
    expect(kcQuestProgress(ctx, { quest: "quest:101" }).missing).toEqual(["prerequisites_unlisted"]);
  });

  it("says the chain is incomplete when a prerequisite number matches no quest", () => {
    if (!existsSync(officialPath)) return;
    dir = mkdtempSync(join(tmpdir(), "kcwiki-"));
    const file = join(dir, "kcwiki-quests.json");
    writeFileSync(file, JSON.stringify({ quests: { 966: { code: "B175", pre: ["Z9"] }, 967: { code: "B176", pre: ["B175"] } } }));
    process.env.KANCOLLE_DATA_SOURCE = "official";
    process.env.KANCOLLE_QUEST_OVERLAY_PATH = file;
    const ds = loadDataset();
    const ctx = { ds, index: buildIndex(ds) };
    const graph = kcQuestGraph(ctx, { quest: "B176", direction: "up" });
    expect(graph).toMatchObject({ status: "partial", missing: ["unresolved_prerequisites"] });
    expect(graph.data?.nodes.find((n) => n.id === 966)?.unresolved_prerequisites).toEqual(["Z9"]);
    expect(kcQuestProgress(ctx, { quest: "B176" }).status).toBe("partial");
    expect(kcQuestGraph(ctx, { quest: "B175", direction: "down" }).status).toBe("ok"); // nothing above was asked for
  });

  it("reports a file it can't read and carries on without it", () => {
    if (!existsSync(officialPath)) return;
    dir = mkdtempSync(join(tmpdir(), "kcwiki-"));
    const file = join(dir, "kcwiki-quests.json");
    writeFileSync(file, "{");
    process.env.KANCOLLE_DATA_SOURCE = "official";
    process.env.KANCOLLE_QUEST_OVERLAY_PATH = file;
    const ds = loadDataset();
    expect(ds.capabilities).not.toContain("quest_prerequisites");
    expect(ds.quest_overlay).toBeNull();
    expect(ds.warnings?.join("\n")).toContain("kcwiki quest list not used");
  });
});

describe("kc_update_quests", () => {
  const officialPath = join(process.cwd(), "data", "official", "dataset.json");
  const serve = (bodies: Record<string, unknown>) =>
    (async (url: string | URL | Request) => {
      const body = bodies[String(url)];
      return body === undefined ? new Response("", { status: 503 }) : new Response(JSON.stringify(body));
    }) as typeof fetch;
  let dir: string | undefined;
  afterEach(() => {
    delete process.env.KANCOLLE_QUEST_OVERLAY_PATH;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function officialContext() {
    dir = mkdtempSync(join(tmpdir(), "kcwiki-"));
    process.env.KANCOLLE_DATA_SOURCE = "official";
    process.env.KANCOLLE_QUEST_OVERLAY_PATH = join(dir, "kcwiki-quests.json");
    const ds = loadDataset();
    return { file: process.env.KANCOLLE_QUEST_OVERLAY_PATH, ctx: { ds, index: buildIndex(ds) } };
  }

  it("downloads the list and uses it without a restart", async () => {
    if (!existsSync(officialPath)) return;
    const { file, ctx } = officialContext();
    expect(kcQuestGraph(ctx, { quest: "B176", direction: "up" }).status).toBe("partial");
    const result = await kcUpdateQuests(ctx, serve({ [KCWIKI_URLS[0]!]: { 966: { code: "B175", pre: [] }, 967: { code: "B176", pre: ["B175"] } }, [KCWIKI_URLS[1]!]: {} }));
    expect(result).toMatchObject({ status: "ok", data: { source: file, quests: 2, prerequisites: 1 } });
    expect(kcQuestGraph(ctx, { quest: "B176", direction: "up" }).status).toBe("ok");
    expect(existsSync(file)).toBe(true);
  });

  it("keeps the file and the loaded data when the download fails", async () => {
    if (!existsSync(officialPath)) return;
    const { file, ctx } = officialContext();
    writeFileSync(file, JSON.stringify({ quests: { 967: { code: "B176", pre: [] } } }));
    const before = ctx.ds;
    const result = await kcUpdateQuests(ctx, serve({ [KCWIKI_URLS[0]!]: { 967: { code: "B176" } } })); // the second URL fails
    expect(result).toMatchObject({ status: "error", error: { code: "download_failed" } });
    expect(ctx.ds).toBe(before);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ quests: { 967: { code: "B176", pre: [] } } });
  });

  it("refuses an empty list", async () => {
    if (!existsSync(officialPath)) return;
    const { file, ctx } = officialContext();
    const result = await kcUpdateQuests(ctx, serve({ [KCWIKI_URLS[0]!]: {}, [KCWIKI_URLS[1]!]: {} }));
    expect(result).toMatchObject({ status: "error", error: { code: "download_failed" } });
    expect(existsSync(file)).toBe(false);
  });
});
