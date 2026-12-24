/**
 * AI 对话数据库工具核心（纯逻辑，不依赖 vscode API）。
 *
 * 原生 VSCode LM 工具与 stdio MCP 服务共用同一份工具定义、作用域校验与执行实现，
 * 保证两种宿主下 AI 的能力边界完全一致：
 *  - 只能访问用户显式「添加到 AI 对话」的连接 / 库 / 表；
 *  - dbtool_query 只允许单条只读 SQL，且必须至少添加整个库或整个连接；
 *  - 所有工具都不接触连接凭据（密码 / token 只留在后端）。
 */
import { pickTables } from '../../../../src/platform/database/utils/table';
import { isDocumentDb } from '../../../../src/typings/database-types';

/** 用户添加到对话的引用目标（层级：连接 > 库 > 表） */
export interface DbChatRef {
  connectionId: string;
  database?: string;
  table?: string;
}

export interface ChatToolApi {
  call<T = any>(pathname: string, body?: any): Promise<T>;
}

export interface ChatToolDefinition {
  name: string;
  invocationMessage: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  confirmation?: string;
}

export const CHAT_TOOL_DEFINITIONS: ChatToolDefinition[] = [
  {
    name: 'dbtool_attached',
    invocationMessage: '读取已添加到对话的数据库引用',
    description:
      'List the database connections, databases and tables the user explicitly attached to this conversation. Call this first before any other dbtool_* tool. No side effects.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'dbtool_list_databases',
    invocationMessage: '列出数据库连接中的库',
    description:
      'List databases of an attached connection. Requires that the user attached the whole connection (not just one database or table).',
    inputSchema: {
      type: 'object',
      properties: { connectionId: { type: 'string', description: 'Connection id from dbtool_attached' } },
      required: ['connectionId'],
    },
  },
  {
    name: 'dbtool_list_tables',
    invocationMessage: '列出数据库中的表',
    description:
      'List tables (and their row counts / comments) in an attached database. Requires that the user attached that database or its connection.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string' },
      },
      required: ['connectionId', 'database'],
    },
  },
  {
    name: 'dbtool_describe_table',
    invocationMessage: '读取表结构',
    description:
      'Read column names, types, primary key flags, defaults, comments and indexes of an attached table. No side effects.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string' },
        table: { type: 'string' },
      },
      required: ['connectionId', 'database', 'table'],
    },
  },
  {
    name: 'dbtool_sample_rows',
    invocationMessage: '读取表样例数据',
    description:
      'Read a small page of sample rows (or documents for MongoDB) from an attached table. Works for both relational and document databases. No side effects.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string' },
        table: { type: 'string' },
        limit: { type: 'number', description: 'Max rows, 1-20 (default 5)' },
      },
      required: ['connectionId', 'database', 'table'],
    },
  },
  {
    name: 'dbtool_query',
    invocationMessage: '执行只读 SQL 查询',
    description:
      'Run a single read-only SQL query (SELECT / WITH / EXPLAIN / SHOW / DESC / PRAGMA) against an attached connection or database. Requires database-level or connection-level attachment; table-only attachments are not enough. Writes are rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string', description: 'Optional default database for unqualified names' },
        sql: { type: 'string', description: 'Single read-only SQL statement' },
      },
      required: ['connectionId', 'sql'],
    },
    confirmation:
      '只读 SQL 查询将在用户配置的数据库连接上执行。请确认查询范围与成本（大表全扫描可能较慢）；写操作会被工具拒绝。',
  },
];

export function refKey(ref: DbChatRef): string {
  return `${ref.connectionId}|${ref.database || ''}|${ref.table || ''}`;
}

/** 去重并丢弃不完整的引用；已有更宽泛的引用时折叠掉被覆盖的子引用。 */
export function dedupeRefs(refs: DbChatRef[]): DbChatRef[] {
  const clean = refs
    .filter((r) => r && typeof r.connectionId === 'string' && r.connectionId.trim())
    .map((r) => ({
      connectionId: r.connectionId.trim(),
      database: r.database?.trim() || undefined,
      table: r.table?.trim() || undefined,
    }))
    .filter((r) => !r.table || !!r.database);
  const byKey = new Map<string, DbChatRef>();
  for (const r of clean) byKey.set(refKey(r), r);
  const list = [...byKey.values()];
  return list.filter(
    (r) =>
      !list.some(
        (other) =>
          other !== r &&
          other.connectionId === r.connectionId &&
          !other.database &&
          (!!r.database || !!r.table)
      ) &&
      !(
        r.database &&
        !r.table &&
        list.some(
          (other) =>
            other !== r &&
            other.connectionId === r.connectionId &&
            other.database === r.database &&
            !other.table
        )
      )
  );
}

/** target 是否落在已添加引用的作用域内。 */
export function isWithinScope(refs: DbChatRef[], target: DbChatRef): boolean {
  return dedupeRefs(refs).some(
    (ref) =>
      ref.connectionId === target.connectionId &&
      (!ref.database || ref.database === target.database) &&
      (!ref.table || ref.table === target.table)
  );
}

/** 是否拥有整个连接或整个库的权限（可执行自由只读 SQL）。 */
export function hasDatabaseScope(
  refs: DbChatRef[],
  connectionId: string,
  database?: string
): boolean {
  return dedupeRefs(refs).some(
    (ref) =>
      ref.connectionId === connectionId &&
      (!ref.database || (database && ref.database === database)) &&
      !ref.table
  );
}

const READONLY_PREFIX =
  /^(select|with|explain|show|desc|describe|pragma|values)\b/i;
const FORBIDDEN_SQL =
  /\b(insert|update|delete|drop|alter|create|truncate|replace|merge|grant|revoke|commit|rollback|call|exec|execute|attach|detach|vacuum|copy|load_data|outfile|dumpfile|load_file|writable_schema|set)\b/i;

/** 单条只读 SQL 校验：允许 SELECT/WITH/EXPLAIN/SHOW/DESC/PRAGMA/VALUES，拒绝写语句与多语句。 */
export function isReadOnlySql(sql: string): boolean {
  const cleaned = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim()
    .replace(/;+\s*$/, '')
    .trim();
  if (!cleaned || cleaned.includes(';')) return false;
  if (!READONLY_PREFIX.test(cleaned)) return false;
  // 去掉字符串字面量与引号标识符，避免 WHERE name='delete' 被误判为写语句
  const keywords = cleaned
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, '``')
    .replace(/\[[^\]]*\]/g, '[]');
  // WITH ... INSERT / UPDATE / DELETE 是合法的 CTE 写语句，必须拒绝
  if (/^with\b/i.test(keywords) && /\b(insert|update|delete|merge|create|drop)\b/i.test(keywords)) {
    return false;
  }
  if (FORBIDDEN_SQL.test(keywords)) return false;
  return true;
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars
    ? text.slice(0, maxChars) + `\n... (truncated, total ${text.length} chars)`
    : text;
}

function formatJson(value: any, maxChars = 30000): string {
  try {
    return truncate(JSON.stringify(value, null, 2) ?? 'null', maxChars);
  } catch {
    return truncate(String(value), maxChars);
  }
}

function fail(message: string): never {
  throw new Error(message);
}

async function connectionOf(api: ChatToolApi, connectionId: string): Promise<any> {
  const list = (await api.call<any[]>('/api/database/getConnections')) || [];
  return list.find((c) => c?.id === connectionId);
}

function rowsToObjects(data: any): any[] {
  if (!Array.isArray(data)) return [];
  if (data.length === 0) return [];
  if (typeof data[0] === 'object' && !Array.isArray(data[0])) return data;
  if (Array.isArray(data[0])) {
    const cols = Array.from({ length: data[0].length }, (_, i) => `column${i + 1}`);
    return data.map((row) =>
      Object.fromEntries(cols.map((c, i) => [c, (row as any[])[i]]))
    );
  }
  return data.map((v) => ({ result: v }));
}

/** 执行单个工具调用，返回交给模型的文本结果。 */
export async function runChatTool(
  api: ChatToolApi,
  refs: DbChatRef[],
  name: string,
  input: any = {}
): Promise<string> {
  const args = input && typeof input === 'object' ? input : {};
  const attached = dedupeRefs(refs);

  switch (name) {
    case 'dbtool_attached':
      return attached.length
        ? formatJson({ references: attached })
        : '没有已添加到对话的数据库引用。请右键数据库树节点 →「添加到 AI 对话」。\nNo database references attached. Right-click a connection/database/table in the Database Explorer and choose "添加到 AI 对话".';

    case 'dbtool_list_databases': {
      const connectionId = String(args.connectionId || '');
      if (!isWithinScope(attached, { connectionId })) {
        fail('该连接未完整添加到对话，无法列出所有库。请重新添加连接节点。');
      }
      const dbs = await api.call<any[]>('/api/database/getDatabases', { id: connectionId });
      return formatJson(dbs);
    }

    case 'dbtool_list_tables': {
      const connectionId = String(args.connectionId || '');
      const database = String(args.database || '');
      if (!connectionId || !database) fail('Missing parameters: connectionId, database');
      if (!isWithinScope(attached, { connectionId, database })) {
        fail(`库 ${connectionId}/${database} 未添加到对话，禁止访问。`);
      }
      const tables = (await api.call<any[]>('/api/database/getTables', { id: connectionId, database })) || [];
      return formatJson(pickTables(tables).map((t) => ({
        name: t.name,
        rowCount: t.rowCount,
        comment: t.comment,
      })));
    }

    case 'dbtool_describe_table': {
      const connectionId = String(args.connectionId || '');
      const database = String(args.database || '');
      const table = String(args.table || '');
      if (!connectionId || !database || !table) fail('Missing parameters: connectionId, database, table');
      if (!isWithinScope(attached, { connectionId, database, table })) {
        fail(`表 ${connectionId}/${database}/${table} 未添加到对话，禁止访问。`);
      }
      const info = await api.call<any>('/api/database/getTableInfo', { id: connectionId, database, table });
      const columns = (info?.columns || []).map((c: any) => ({
        name: c.name,
        type: c.type,
        nullable: c.nullable,
        primary: c.isPrimary,
        autoIncrement: c.isAutoIncrement,
        defaultValue: c.defaultValue,
        comment: c.comment,
      }));
      return formatJson({ connectionId, database, table, comment: info?.comment, columns, indexes: info?.indexes });
    }

    case 'dbtool_sample_rows': {
      const connectionId = String(args.connectionId || '');
      const database = String(args.database || '');
      const table = String(args.table || '');
      if (!connectionId || !database || !table) fail('Missing parameters: connectionId, database, table');
      if (!isWithinScope(attached, { connectionId, database, table })) {
        fail(`表 ${connectionId}/${database}/${table} 未添加到对话，禁止访问。`);
      }
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 5));
      const conn = await connectionOf(api, connectionId);
      const document = isDocumentDb(String(conn?.type || ''));
      const res = await api.call<any>('/api/database/getTableData', {
        id: connectionId,
        database,
        table,
        page: 1,
        pageSize: limit,
        ...(document ? { document: true } : {}),
      });
      return formatJson({
        connectionId,
        database,
        table,
        total: res?.total,
        rows: document ? res?.data || [] : rowsToObjects(res?.data),
      });
    }

    case 'dbtool_query': {
      const connectionId = String(args.connectionId || '');
      const database = args.database ? String(args.database) : undefined;
      const sql = String(args.sql || '');
      if (!connectionId || !sql) fail('Missing parameters: connectionId, sql');
      if (!hasDatabaseScope(attached, connectionId, database)) {
        fail(
          '自由 SQL 查询仅允许对已添加「整个连接」或「整个库」的目标执行；请重新添加连接或库节点，或改用 dbtool_sample_rows。'
        );
      }
      if (!isReadOnlySql(sql)) {
        fail('仅允许执行单条只读 SQL（SELECT / WITH / EXPLAIN / SHOW / DESC / PRAGMA），写操作已拒绝。');
      }
      const result = await api.call<any>('/api/database/executeQuery', {
        id: connectionId,
        sql,
        ...(database ? { database } : {}),
      });
      return formatJson({ sql, rows: rowsToObjects(result).slice(0, 100) });
    }

    default:
      fail(`未知工具: ${name}`);
  }
}
