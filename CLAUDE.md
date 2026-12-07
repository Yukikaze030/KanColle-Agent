@AGENTS.md

## Claude Code

- 克隆仓库后先运行 `npm install` 与 `npm run build`，再执行一次 `npm run setup:claude`：将 Skills 链接至 `.claude/skills`，将 `kcwiki-researcher` 子 Agent 写入 `.claude/agents`，并生成注册 Data MCP 的 `.mcp.json`。完成后重启 Claude Code。
- 该脚本不注册 Poi MCP（需运行 Poi 并配置 Token）；未配置时，玩家数据通过 `kc3kai` 获取。
