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
    '[fdb2] 引用仅含标识，无需先列举库表或读取本文件；直接用上面已知的标识按需调用工具：',
    '- 行数/统计/自定义查询：dbtool_query（单条只读 SQL，须带 LIMIT 或 COUNT/SUM 等聚合）；',
    '- 预览样例数据：dbtool_sample_rows（limit ≤ 20）；字段/索引/外键：dbtool_describe_table；',
    '- MongoDB 用 dbtool_aggregate（只读聚合管道）。',
    '仅在标识不明确时才调用 dbtool_attached；若看不到 dbtool_* 工具，请切到 Agent 模式或用 #dbtoolAttached 引用。',
    '安全边界：仅可访问上面已添加的连接/库/表；写操作与无界全表扫描会被拒绝。',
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
