/**
 * Moves each pin in scripts/quest-sources.json to the newest commit that changed its file, when the
 * file's content differs, with the new SHA-256; `npm run fetch:data` then rebuilds the dataset from
 * the new pins.
 * Run daily by .github/workflows/update-quest-data.yml. Leaves the file untouched when nothing moved.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchJson } from "./fetch-json.mjs";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "quest-sources.json");
const PINNED = /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([0-9a-f]{40})\/(.+)$/;
const headers = {
  accept: "application/vnd.github+json",
  ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

const sources = JSON.parse(readFileSync(FILE, "utf8"));
const moved = [];
for (const [key, url] of Object.entries(sources)) {
  if (key.endsWith("_sha256")) continue;
  const [, repo, pinned, path] = PINNED.exec(url) ?? [];
  if (!repo) throw new Error(`${key}: not a raw.githubusercontent.com URL pinned to a commit`);
  const response = await fetch(`https://api.github.com/repos/${repo}/commits?path=${encodeURIComponent(path)}&per_page=1`, { headers });
  if (!response.ok) throw new Error(`${repo} ${path}: GitHub API HTTP ${response.status}`);
  const latest = (await response.json())[0]?.sha;
  if (!/^[0-9a-f]{40}$/.test(latest ?? "")) throw new Error(`${repo} ${path}: no commit found`);
  if (latest === pinned) continue;
  const next = url.replace(pinned, latest);
  const hash = createHash("sha256").update(JSON.stringify(await fetchJson(next))).digest("hex");
  // the pin may be a later commit that didn't touch the file: same data, nothing to rebuild
  if (hash === sources[`${key}_sha256`]) continue;
  sources[key] = next;
  sources[`${key}_sha256`] = hash;
  moved.push(`${key}: ${repo}@${pinned.slice(0, 7)} → ${latest.slice(0, 7)}`);
}

if (moved.length) {
  writeFileSync(FILE, JSON.stringify(sources, null, 2) + "\n");
  console.log(moved.join("\n"));
} else {
  console.log("Quest sources unchanged.");
}
