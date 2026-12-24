/**
 * 把用户添加到 AI 对话的连接 / 库 / 表引用，整理成一份供模型阅读的 Markdown 上下文。
 *
 * 内容只包含连接元数据（不含密码 / token）、表结构与少量样例数据；
 * 大体量数据的进一步分析交给 dbtool_* 原生工具 / MCP 工具按需查询。
 */
import { pickTables } from '../../../../src/platform/database/utils/table';
import { isDocumentDb } from '../../../../src/typings/database-types';
import type { DatabaseBridge } from './DatabaseBridge';
import { dedupeRefs, type DbChatRef } from './chat-tools-core';

export interface BuiltChatContext {
  /** 对话引用 chip 的文件名与标题 */
  name: string;
  title: string;
  /** 最终注入对话的上下文全文 */
  text: string;
  refs: DbChatRef[];
  toolHint: string;
}

const MAX_CONTEXT_CHARS = 24000;
const MAX_CONNECTION_DATABASES = 10;
const MAX_DATABASE_SCHEMAS = 5;
const MAX_CONNECTION_TABLES = 4;
const SAMPLE_ROWS = 5;

function quoteIdentifier(type: string, identifier: string): string {
  const t = String(type || '').toLowerCase();
  if (t === 'mysql' || t === 'mariadb' || t === 'clickhouse') return `\`${identifier}\``;
  if (t === 'mssql' || t === 'sqlserver') return `[${identifier}]`;
  return `"${identifier}"`;
}

function shortJson(value: any, maxChars = 3000): string {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return 'null';
    return text.length > maxChars ? text.slice(0, maxChars) + '…(truncated)' : text;
  } catch {
    return String(value);
  }
}

function rowsToObjects(data: any): any[] {
  if (!Array.isArray(data) || data.length === 0) return [];
  if (typeof data[0] === 'object' && !Array.isArray(data[0])) return data;
  if (Array.isArray(data[0])) {
    const cols = Array.from({ length: data[0].length }, (_, i) => `column${i + 1}`);
    return data.map((row) => Object.fromEntries(cols.map((c, i) => [c, (row as any[])[i]])));
  }
  return data.map((v) => ({ result: v }));
}

export class DbChatContextBuilder {
  constructor(private bridge: DatabaseBridge) {}

  async build(refs: DbChatRef[]): Promise<BuiltChatContext> {
    const list = dedupeRefs(refs);
    if (list.length === 0) throw new Error('没有可添加到对话的数据库引用');

    const conns = (await this.bridge.call<any[]>('/api/database/getConnections')) || [];
    const connMap = new Map<string, any>(conns.map((c) => [c.id, c]));
    const sections: string[] = [];
    const labelParts: string[] = [];

    for (const ref of list) {
      const conn = connMap.get(ref.connectionId);
      const connName = conn?.name || ref.connectionId;
      const type = String(conn?.type || '').toLowerCase();

      if (ref.database && ref.table) {
        labelParts.push(ref.table);
        sections.push(await this.tableSection(conn, type, ref.connectionId, ref.database, ref.table));
      } else if (ref.database) {
        labelParts.push(ref.database);
        sections.push(await this.databaseSection(conn, type, ref.connectionId, ref.database));
      } else {
        labelParts.push(connName);
        sections.push(await this.connectionSection(conn, type, ref.connectionId));
      }
    }

    const label =
      labelParts.length <= 2
        ? labelParts.join(' · ')
        : `${labelParts.slice(0, 2).join(' · ')} +${labelParts.length - 2}`;

    const header = [
      '# fdb2 数据库上下文',
      '',
      `已添加到对话的引用：${list.length} 项（${labelParts.join('、')}）。`,
      '以下内容仅包含连接元数据、表结构与少量样例数据，不包含密码或访问令牌；更多分析请使用下方 dbtool_* 工具。',
      '',
    ].join('\n');

    const body = sections.join('\n---\n\n');
    const clipped =
      body.length > MAX_CONTEXT_CHARS
        ? body.slice(0, MAX_CONTEXT_CHARS) + '\n\n...（上下文过长已截断，可使用 dbtool_* 工具按需读取）'
        : body;

    const toolHint = [
      '[dbtool] 可用只读工具（原生 LM 工具或 MCP 工具，取决于当前宿主）：',
      '  dbtool_attached — 先调用，查看已添加的连接/库/表',
      '  dbtool_list_databases / dbtool_list_tables / dbtool_describe_table / dbtool_sample_rows',
      '  dbtool_query — 单条只读 SQL 统计分析（SELECT / WITH / EXPLAIN / SHOW / DESC / PRAGMA）',
      '安全边界：仅能访问上述已添加的连接/库/表；dbtool_query 需要添加整个连接或整个库，写操作会被拒绝。',
      '请基于表结构与样例数据编写查询，用 dbtool_query 或 dbtool_sample_rows 获取更多数据后再做分析。',
    ].join('\n');

    return {
      name: label,
      title: label,
      text: `${header}${clipped}\n\n${toolHint}\n`,
      refs: list,
      toolHint,
    };
  }

  private async connectionSection(conn: any, type: string, connectionId: string): Promise<string> {
    const lines = [
      `## 连接：${conn?.name || connectionId}`,
      `- 类型：${type.toUpperCase() || '未知'}`,
      ...(conn?.host ? [`- 地址：${conn.host}${conn.port ? ':' + conn.port : ''}`] : []),
    ];
    try {
      const dbs = (await this.bridge.call<any[]>('/api/database/getDatabases', { id: connectionId })) || [];
      lines.push(`- 数据库（共 ${dbs.length} 个，展示前 ${MAX_CONNECTION_DATABASES} 个）：${dbs.slice(0, MAX_CONNECTION_DATABASES).map((d) => typeof d === 'string' ? d : d?.name).filter(Boolean).join('、') || '（无）'}`);
      for (const db of dbs.slice(0, 3)) {
        const dbName = typeof db === 'string' ? db : db?.name;
        if (!dbName) continue;
        try {
          const tables = (await this.bridge.call<any[]>('/api/database/getTables', { id: connectionId, database: dbName })) || [];
          const picked = pickTables(tables);
          lines.push(`  - ${dbName}：${picked.slice(0, MAX_CONNECTION_TABLES).map((t) => t.name).join('、') || '（无表）'}${picked.length > MAX_CONNECTION_TABLES ? ` 等 ${picked.length} 张表` : ''}`);
        } catch (e: any) {
          lines.push(`  - ${dbName}：读取表列表失败（${e?.message || e}）`);
        }
      }
    } catch (e: any) {
      lines.push(`- 读取数据库列表失败：${e?.message || e}`);
    }
    lines.push('- 完整表清单与分析请使用 dbtool_list_databases / dbtool_list_tables / dbtool_query。');
    return lines.join('\n') + '\n';
  }

  private async databaseSection(conn: any, type: string, connectionId: string, database: string): Promise<string> {
    const dbIdent = quoteIdentifier(type, database);
    const lines = [
      `## 数据库：${conn?.name || connectionId} / ${dbIdent}`,
      `- 类型：${type.toUpperCase() || '未知'}`,
    ];
    try {
      const tables = (await this.bridge.call<any[]>('/api/database/getTables', { id: connectionId, database })) || [];
      const picked = pickTables(tables);
      lines.push(`- 表/集合（共 ${picked.length} 个）：`);
      for (const t of picked) {
        const parts = [t.name, t.rowCount !== undefined ? `${t.rowCount} 行` : '', t.comment || ''].filter(Boolean);
        lines.push(`  - ${parts.join(' · ')}`);
      }
      for (const t of picked.slice(0, MAX_DATABASE_SCHEMAS)) {
        lines.push('', ...(await this.tableBody(type, connectionId, database, t.name, true)));
      }
      if (picked.length > MAX_DATABASE_SCHEMAS) {
        lines.push('', `> 其余 ${picked.length - MAX_DATABASE_SCHEMAS} 张表的结构可用 dbtool_describe_table 按需读取。`);
      }
    } catch (e: any) {
      lines.push(`- 读取表列表失败：${e?.message || e}`);
    }
    return lines.join('\n') + '\n';
  }

  private async tableSection(
    conn: any,
    type: string,
    connectionId: string,
    database: string,
    table: string
  ): Promise<string> {
    const dbIdent = quoteIdentifier(type, database);
    const tableIdent = quoteIdentifier(type, table);
    const lines = [
      `## 表：${conn?.name || connectionId} / ${dbIdent}.${tableIdent}`,
      `- 连接类型：${type.toUpperCase() || '未知'}`,
    ];
    lines.push('', ...(await this.tableBody(type, connectionId, database, table, false)));
    return lines.join('\n') + '\n';
  }

  private async tableBody(
    type: string,
    connectionId: string,
    database: string,
    table: string,
    compact: boolean
  ): Promise<string[]> {
    const lines: string[] = [`### ${table}`];
    const doc = isDocumentDb(type);
    try {
      const info = await this.bridge.call<any>('/api/database/getTableInfo', {
        id: connectionId, database, table,
      });
      if (info?.comment) lines.push(`- 注释：${info.comment}`);
      const cols = info?.columns || [];
      lines.push(`- 字段（${cols.length}）：`);
      for (const c of cols) {
        const attrs = [
          c.type,
          c.isPrimary ? 'PK' : '',
          c.nullable === false || c.notNull ? 'NOT NULL' : '',
          c.isAutoIncrement ? 'AUTO_INCREMENT' : '',
          c.defaultValue !== undefined && c.defaultValue !== null ? `默认 ${c.defaultValue}` : '',
          c.comment || '',
        ].filter(Boolean);
        lines.push(`  - ${c.name}${attrs.length ? '：' + attrs.join(' · ') : ''}`);
      }
      if (info?.indexes?.length && !compact) {
        lines.push(`- 索引：${info.indexes.map((i: any) => i.name || JSON.stringify(i)).join('、')}`);
      }
    } catch (e: any) {
      lines.push(`- 结构读取失败：${e?.message || e}`);
    }

    try {
      const limit = compact ? 3 : SAMPLE_ROWS;
      const res = await this.bridge.call<any>('/api/database/getTableData', {
        id: connectionId, database, table, page: 1, pageSize: limit,
        ...(doc ? { document: true } : {}),
      });
      const rows = doc ? res?.data || [] : rowsToObjects(res?.data);
      lines.push(`- 样例数据（前 ${rows.length} 条${res?.total !== undefined ? ` / 共 ${res.total} 条` : ''}）：`);
      lines.push('```json', shortJson(rows), '```');
    } catch (e: any) {
      lines.push(`- 样例数据读取失败：${e?.message || e}`);
    }
    return lines;
  }
}
