/**
 * 构建注入 AI 对话框的轻量引用与提示词（纯本地逻辑，零数据库请求）。
 *
 * 不在点击时预先拉取表结构 / 样例数据：引用只携带连接/库/表标识与按需调用说明，
 * AI 真正需要结构与数据时再调用 dbtool_* 工具，避免大表 COUNT(*) 与串行查询拖慢交互。
 */
import { dedupeRefs, type DbChatRef } from './chat-tools-core';

export interface BuiltChatContext {
  /** 对话引用 chip 的文件名与标题 */
  name: string;
  title: string;
  /** 注入对话的上下文全文 */
  text: string;
  refs: DbChatRef[];
  toolHint: string;
}

export function buildChatPrompt(refs: DbChatRef[]): BuiltChatContext {
  const list = dedupeRefs(refs);
  if (list.length === 0) throw new Error('没有可添加到对话的数据库引用');

  const labelParts = list.map((r) => [r.database, r.table].filter(Boolean).join('.') || '(整个连接)');
  const label =
    labelParts.length <= 2
      ? labelParts.join(' · ')
      : `${labelParts.slice(0, 2).join(' · ')} +${labelParts.length - 2}`;

  const refLines = list.map((r, i) => {
    const parts = [r.connectionId, r.database, r.table].filter(Boolean).join(' / ');
    return `${i + 1}. ${parts}`;
  });

  const toolHint = [
    '[fdb2] 按需分析流程（引用仅含标识，未预先读取表结构或数据）：',
    '1. 先调用 dbtool_attached，获取已添加引用的 connectionId、连接类型与授权范围；',
    '2. 需要字段结构时调用 dbtool_describe_table（含索引/外键），需要样例时调用 dbtool_sample_rows（limit ≤ 20，可用 page 翻页）；',
    '3. 需要统计/聚合分析时调用 dbtool_query 执行单条只读 SQL（SELECT/WITH/EXPLAIN/SHOW/DESC/PRAGMA），必须写 LIMIT 或用 GROUP BY/COUNT/SUM 等聚合；表级引用也可查询，但 SQL 的 FROM/JOIN 表必须全部在已添加的表内；',
    '4. 文档型数据库（MongoDB）不能执行 SQL，改用 dbtool_aggregate 传只读聚合管道（须含 $limit 或 $group/$count）；',
    '5. dbtool_list_databases / dbtool_list_tables 可浏览已授权范围内的库、表与视图。',
    '工具可用性：若当前对话模式看不到 dbtool_* 工具，请切到 Agent 模式或用 #dbtoolAttached 显式引用；部分宿主的工具名会带命名空间前缀（如 fdb2_dbtool_attached / mcp__fdb2__dbtool_attached），按宿主实际列出的工具名调用。',
    '安全边界：连接级引用=可查整个连接；库级引用=仅限该库（禁止跨 schema）；表级引用=仅限已添加表的受限查询；写操作与无界全表扫描会被拒绝；上下文与工具均不含密码或令牌。',
  ].join('\n');

  const text = [
    '# fdb2 数据库对话引用',
    '',
    `用户已把以下 ${list.length} 个数据库目标添加到本次对话（${label}）：`,
    ...refLines,
    '',
    toolHint,
    '',
  ].join('\n');

  return { name: label, title: label, text, refs: list, toolHint };
}
