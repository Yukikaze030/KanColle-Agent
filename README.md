# KanColle Agent

面向《艦隊これくしょん -艦これ-》的个人 AI 助手（Analysis Assistant）。

## 核心原则

```text
Poi MCP              = 玩家现在有什么
KanColle Data MCP    = 游戏数据库是什么
Wiki Researcher      = 游戏应该怎么玩
Main Agent           = 根据这个玩家的情况，现在应该怎么做
```

**不使用** Vector DB / Embedding / RAG / Wiki MCP。

## 组件

| 包 | 说明 |
|----|------|
| `@kancolle-agent/shared` | 共享 Ref / Result / Types |
| `@kancolle-agent/data-mcp` | 静态数据 MCP（stdio） |
| `poi-plugin-kancolle-mcp` | Poi 插件 + 玩家数据 MCP（localhost HTTP） |
| `@kancolle-agent/kc3kai-reader` | 只读解析 Damecon 中的 KC3Kai 数据；提供 `kc3` 命令执行当前状态与历史 SQL 查询 |
| `.opencode/` | Main Agent / kcwiki-researcher / Skills |

## 快速开始

```bash
npm install
npm run build
npm test
npm run verify
```

## 安装到 OpenCode

```bash
npm run setup
```

会把 agents / skills / Data MCP 配置写入本仓库的 `.opencode/` 与 `opencode.jsonc`。

## Claude Code

```bash
npm run setup:claude
```

请在完成「快速开始」中的步骤后运行（需先执行 `npm install` 与 `npm run build`），随后在 Claude Code 中打开本仓库即可。

## Poi 插件

1. 在 Poi 中安装 `packages/poi-plugin-mcp`
2. 首次运行会在插件数据目录生成 MCP Access Token
3. 将 Token 写入环境变量 `KANCOLLE_POI_MCP_TOKEN`（勿提交 Git）
4. MCP 监听 `http://127.0.0.1:<port>/mcp`（默认端口见 `config/kancolle.json`）

## KC3Kai（Damecon）

适用于使用 Damecon + KC3Kai 而非 Poi 的提督。KC3Kai 会保存舰娘、装备、舰队、任务，以及出击、战斗、掉落、远征、演习和资源变动历史；`kc3` 以只读方式从 Damecon 数据文件夹导入 SQLite 缓存并查询。无需在 Damecon 或 KC3Kai 中安装插件或更改设置，Damecon 可保持打开。

需要 Node 22.16 及以上版本。

```bash
npm run kc3 -- status
npm run kc3 -- schema
npm run kc3 -- query "SELECT …"
```

任务编号与中文名默认取自 KC3Kai 自带的任务数据；执行 `npm run kc3 -- update-quests` 可下载 kcwiki 任务表（即 Poi 所用数据）以覆盖最新任务。

默认按 Damecon 自身规则查找数据文件夹（含自定义文件夹）。若 Damecon 将数据保存在程序旁（便携模式），或因其他原因无法自动定位，可通过 `--data-dir` 指定该文件夹，或设置环境变量 `KC3KAI_DATA_DIR`。

Agent 的具体使用方式见 `kc3kai` Skill。

## 数据可靠性

所有服务遵守：

- 不知道 ≠ 没有
- 没有加载 ≠ 数量 0
- 找不到 ≠ 系统错误
- 数据不足 ≠ 可以推测

## 文档

- [系统设计](./KanColle%20AI%20Agent%20完整系统设计文档.md)
- [Poi MCP](./docs/POI_MCP.md)
- [Data MCP](./docs/DATA_MCP.md)
- [MCP Tools](./docs/MCP_TOOLS.md)
- [Skills](./docs/SKILLS.md)
- [部署](./docs/DEPLOYMENT.md)

## V1 不实现

自动游戏、自动出击/远征/改修、RAG、Vector DB、云账号同步、网页管理后台。

## License

MIT
