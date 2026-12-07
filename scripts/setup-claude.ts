/**
 * setup-claude.ts — make the OpenCode agents, skills and Data MCP visible to Claude Code.
 * Skills are linked (copied where links aren't allowed), the researcher agent gets the
 * frontmatter Claude Code expects, and .mcp.json registers Data MCP. Safe to re-run.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const skillsSource = join(root, ".opencode", "skills");
const skillsTarget = join(root, ".claude", "skills");
const agentsTarget = join(root, ".claude", "agents");

mkdirSync(skillsTarget, { recursive: true });
let copied = false;
for (const name of readdirSync(skillsSource)) {
  if (!existsSync(join(skillsSource, name, "SKILL.md"))) continue;
  const target = join(skillsTarget, name);
  rmSync(target, { recursive: true, force: true });
  try {
    symlinkSync(relative(skillsTarget, join(skillsSource, name)), target, "junction");
  } catch {
    cpSync(join(skillsSource, name), target, { recursive: true });
    copied = true;
  }
  console.log(`OK skill: ${name}`);
}

// Claude Code subagents need `name`, and their tool list replaces OpenCode's permission block.
const researcher = readFileSync(join(root, ".opencode", "agents", "kcwiki-researcher.md"), "utf8");
const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(researcher); // CRLF on Windows checkouts
if (!match) throw new Error("kcwiki-researcher.md has no frontmatter");
const description = /^description:\s*(.*)$/m.exec(match[1]!)?.[1]?.trim() ?? "KanColle wiki research subagent";
mkdirSync(agentsTarget, { recursive: true });
writeFileSync(
  join(agentsTarget, "kcwiki-researcher.md"),
  `---\nname: kcwiki-researcher\ndescription: ${description}\ntools: WebSearch, WebFetch\n---\n${match[2]}`,
);
console.log("OK agent: kcwiki-researcher");

const mcpPath = join(root, ".mcp.json");
const mcp = existsSync(mcpPath) ? JSON.parse(readFileSync(mcpPath, "utf8")) : {};
mcp.mcpServers = {
  ...mcp.mcpServers,
  // Claude Code on Windows starts commands without a shell, and npx there is a .cmd script
  "kancolle-data":
    process.platform === "win32"
      ? { command: "cmd", args: ["/c", "npx", "tsx", "packages/kancolle-data-mcp/src/index.ts"] }
      : { command: "npx", args: ["tsx", "packages/kancolle-data-mcp/src/index.ts"] },
};
writeFileSync(mcpPath, `${JSON.stringify(mcp, null, 2)}\n`);
console.log("OK .mcp.json: kancolle-data");

console.log(`
Next steps:
1. npm install && npm run build (run once for Data MCP)
2. Restart Claude Code in this folder and approve the kancolle-data MCP server when asked.${
  copied ? "\n3. Skills were copied, not linked. Re-run this script after pulling skill changes." : ""
}`);
