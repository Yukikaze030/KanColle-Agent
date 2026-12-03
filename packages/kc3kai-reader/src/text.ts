// Everything the CLI prints for people and models to read.
export const text = {
  usage: (defaultLimit: number, maxLimit: number) =>
    [
      "只读查询 Damecon 中的 KC3Kai 数据。",
      "",
      "用法：",
      "  kc3 status                 查看数据来源、最近写入时间与各表行数",
      "  kc3 schema [table...]      列出表与视图；指定表名时显示字段及说明",
      '  kc3 query "<SQL>"          执行单条只读 SQLite 语句（"-" 表示从标准输入读取）',
      "  kc3 update-quests          下载 kcwiki 任务表以获取任务编号与中文名（需联网）",
      "",
      "选项：",
      `  --limit <n>       返回行数上限（默认 ${defaultLimit}，最大 ${maxLimit}）`,
      "  --json            以 JSON 输出 {columns, rows, truncated}，替代制表符分隔文本",
      "  --full            不截断过长的单元格内容",
      "  --data-dir <dir>  Damecon 数据文件夹（包含 userdata 的文件夹）；亦可通过 KC3KAI_DATA_DIR 指定",
      "  --rebuild         即使 KC3Kai 数据未变更也重建缓存数据库",
    ].join("\n"),
  missingValue: (option: string) => `${option} 需要提供参数值。`,
  badLimit: (max: number) => `--limit 需要 1 至 ${max} 之间的整数。`,
  unknownOption: (option: string) => `未知选项 ${option}。请运行 kc3 --help 查看用法。`,
  missingSql: '请提供要执行的 SQL，例如 kc3 query "SELECT count(*) FROM ships"，或传 - 从标准输入读取。',
  notReadOnly: "仅允许执行查询：语句必须以 SELECT、WITH、VALUES 或 EXPLAIN 开头。",
  multipleStatements: "每次查询仅允许执行单条 SQL 语句。",
  sqlError: (message: string) => `SQL 错误：${message}\n请运行 kc3 schema 查看表与字段。`,
  truncated: (limit: number, max: number) =>
    `（仅显示前 ${limit} 行；请缩小查询范围、进行聚合，或提高 --limit，最高 ${max}）`,
  noRows: "（无记录）",
  noSuchTable: (name: string) => `不存在名为 ${name} 的表或视图。请运行 kc3 schema 查看列表。`,
  notFound: (searched: string[]) =>
    [
      "未找到 KC3Kai 数据。已检查以下 Damecon 数据文件夹：",
      ...searched.map((s) => `  ${s}`),
      "需在 Damecon 中安装 KC3Kai 并至少进入游戏一次。若 Damecon 数据存放在其他位置，请传入 --data-dir 或设置 KC3KAI_DATA_DIR。",
    ].join("\n"),
  portable:
    "Damecon 已设为将数据保存在程序旁（便携模式），kc3 无法自动定位。请通过 --data-dir 传入 damecon-data 文件夹，或设置 KC3KAI_DATA_DIR。",
  tableFailed: (table: string, reason: string) => `表 ${table} 构建失败且为空：${reason}`,
  statusDataDir: (dir: string, via: string) => `Damecon 数据文件夹：${dir}（来源：${via}）`,
  statusExtension: (id: string) => `KC3Kai 扩展 ID：${id}`,
  statusLastPort: (time: string) => `KC3Kai 最近一次记录母港的时间：${time}（舰娘、舰队与资源均截至此时）`,
  statusNewestWrite: (time: string) => `KC3Kai 历史数据最近写入时间：${time}`,
  unreadable: (id: string, reason: string) =>
    `无法读取更新的 KC3Kai 存储（扩展 ${id}：${reason}）；当前使用的数据可能旧于 KC3Kai 的最新状态。`,
  statusBuilt: (time: string, rebuilt: boolean) =>
    `数据库构建时间：${time}${rebuilt ? "（刚刚重建）" : "（此后 KC3Kai 数据未变更）"}`,
  statusCache: (path: string) => `数据库文件：${path}`,
  statusQuestData: (sources: string) => `任务编号与名称来源：${sources}`,
  questsUpdated: (n: number) => `已下载 kcwiki 任务表（共 ${n} 条任务）。任务编号与中文名现优先采用该表。`,
  questsUpdateFailed: (message: string) => `无法下载 kcwiki 任务表：${message}。仍继续使用 KC3Kai 自带的任务数据。`,
  statusSkipped: (n: number) => `已跳过 ${n} 条无法解码的记录。`,
  accountUnknown: "KC3Kai 当前状态缺少提督 ID（如 Local Storage 缺失或被清空）：无法判断历史数据所属账号，历史表为空；当前状态表也可能为空或不完整。",
  rowsHeader: "各表行数：",
  tablesHeader: "数据表（行数）：",
  viewsHeader: "视图：",
  schemaHint: "运行 kc3 schema <table> 查看字段说明。",
};
