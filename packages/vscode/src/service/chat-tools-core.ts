/**
 * AI 对话数据库工具核心（纯逻辑，不依赖 vscode API）。
 *
 * 原生 VSCode LM 工具与 stdio MCP 服务共用同一份工具定义、作用域校验与执行实现，
 * 保证两种宿主下 AI 的能力边界完全一致：
 *  - 只能访问用户显式「添加到 AI 对话」的连接 / 库 / 表；
 *  - dbtool_query 只允许单条只读 SQL，且必须至少添加整个库或整个连接；
 *  - 所有工具都不接触连接凭据（密码 / token 只留在后端）。
 */
import { isViewTable } from '../../../../src/platform/database/utils/table';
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
      'List the database connections, databases and tables the user explicitly attached to this conversation. Optional: call only when the attached identifiers are unknown or ambiguous; if connectionId/database/table are already known, call the needed tool directly. No side effects.',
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
    invocationMessage: '列出数据库中的表与视图',
    description:
      'List tables AND views (with type, row counts, column counts, sizes and comments) in an attached database. Requires that the user attached that database or its connection.',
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
      'Read column names, types, lengths, precision, primary key flags, defaults, comments, indexes, foreign keys and row count of an attached table or view. No side effects.',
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
      'Read a small page of sample rows (or documents for MongoDB) from an attached table or view. Use page to walk through more rows. Works for both relational and document databases. No side effects.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string' },
        table: { type: 'string' },
        limit: { type: 'number', description: 'Max rows per page, 1-20 (default 5)' },
        page: { type: 'number', description: 'Page number, 1-1000 (default 1)' },
      },
      required: ['connectionId', 'database', 'table'],
    },
  },
  {
    name: 'dbtool_aggregate',
    invocationMessage: '执行 MongoDB 只读聚合',
    description:
      'Run a read-only MongoDB aggregation pipeline on an attached collection. Use this instead of dbtool_query for document databases. 1-20 stages, must include $limit (1-1000) or $group/$count; $out/$merge and other system-state stages are rejected, and $lookup targets must also be attached.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string' },
        table: { type: 'string', description: 'Collection name' },
        pipeline: { type: 'array', description: 'MongoDB aggregation pipeline (1-20 stage objects, e.g. [{"$match":{}},{"$group":{...}}])' },
      },
      required: ['connectionId', 'database', 'table', 'pipeline'],
    },
  },
  {
    name: 'dbtool_query',
    invocationMessage: '执行只读 SQL 查询',
    description:
      'Run a single read-only SQL query (SELECT / WITH / EXPLAIN / SHOW / DESC / PRAGMA) against attached references. If connectionId/database/table are already known, call this directly without calling dbtool_attached or listing databases/tables first. Connection attachment allows the whole connection, database attachment is limited to that database, table attachment only allows SQL whose FROM/JOIN tables are all attached. Always bound the result with LIMIT or aggregation (GROUP BY / COUNT / SUM / ...); unbounded scans are rejected. Writes and non-SQL (MongoDB) queries are rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string', description: 'Optional default database for unqualified names' },
        sql: { type: 'string', description: 'Single bounded read-only SQL statement' },
        limit: { type: 'number', description: 'Max rows returned to the model, 1-1000 (default 100)' },
      },
      required: ['connectionId', 'sql'],
    },
    confirmation:
      '只读 SQL 查询将在用户配置的数据库连接上执行，且限定在已添加的引用范围内。请确认查询范围与成本；无 LIMIT 的全表扫描与写操作会被工具拒绝。',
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

/** 去掉注释与字符串字面量（保留引号标识符，供表名解析与关键字检查使用）。 */
function stripSqlCommentsAndStrings(sql: string): string {
  return String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function unquoteIdentifier(value: string): string {
  return value.replace(/[`"\[\]]/g, '').trim().toLowerCase();
}

export interface SqlTableRef {
  schema?: string;
  table: string;
}

/** 提取 SQL 中 FROM / JOIN 引用的物理表（排除 CTE 别名与派生表）。 */
export function extractSqlTables(sql: string): SqlTableRef[] {
  const cleaned = stripSqlCommentsAndStrings(sql);
  // CTE 名形如 `WITH x AS (...), y AS (...)`；这些名字不是物理表
  const cteNames = new Set<string>();
  for (const match of cleaned.matchAll(/\b([a-z_][\w$]*)\s+as\s*\(/gi)) {
    cteNames.add(match[1].toLowerCase());
  }
  const refs: SqlTableRef[] = [];
  const pattern = /\b(?:from|join)\s+([`"\[]?[\w$]+[`"\]]?(?:\s*\.\s*[`"\[]?[\w$]+[`"\]]?)?)/gi;
  for (const match of cleaned.matchAll(pattern)) {
    const raw = match[1].replace(/\s+/g, '');
    const parts = raw.split('.').map(unquoteIdentifier).filter(Boolean);
    if (!parts.length) continue;
    const schema = parts.length > 1 ? parts[parts.length - 2] : undefined;
    const table = parts[parts.length - 1];
    if (!table || (!schema && cteNames.has(table))) continue;
    refs.push({ ...(schema ? { schema } : {}), table });
  }
  return refs;
}

/** 是否为有界查询：显式行数限制、聚合，或本身结果很小的语句。 */
export function isBoundedQuery(sql: string): boolean {
  const cleaned = stripSqlCommentsAndStrings(sql).trim();
  if (/^(explain|show|desc|describe|pragma|values)\b/i.test(cleaned)) return true;
  if (/\b(limit|top|fetch\s+first|rownum|offset)\b/i.test(cleaned)) return true;
  if (/\b(group\s+by|distinct)\b/i.test(cleaned)) return true;
  if (/\b(count|sum|avg|min|max)\s*\(/i.test(cleaned)) return true;
  // SELECT 1 / SELECT NOW() 之类没有表引用，不会全表扫描
  if (!/\b(from|join)\b/i.test(cleaned)) return true;
  return false;
}

/**
 * 校验只读 SQL 的作用域，返回传给后端的默认库。
 * - 连接级引用：整个连接已授权；
 * - 库级引用：只允许该库，禁止 SQL 里显式引用其它 schema；
 * - 表级引用：SQL 的 FROM/JOIN 表必须全部落在已添加的表内。
 */
export function validateQueryScope(
  refs: DbChatRef[],
  connectionId: string,
  database: string | undefined,
  sql: string
): string | undefined {
  const connRefs = dedupeRefs(refs).filter((r) => r.connectionId === connectionId);
  if (!connRefs.length) fail(`连接 ${connectionId} 未添加到对话，禁止查询。`);
  if (connRefs.some((r) => !r.database && !r.table)) return database;

  const dbRefs = connRefs.filter((r) => r.database && !r.table).map((r) => r.database as string);
  const tableRefs = connRefs.filter((r) => r.table);
  const tables = extractSqlTables(sql);

  if (dbRefs.length) {
    if (database && !dbRefs.includes(database)) {
      fail(`库 ${database} 未添加到对话；仅可查询 ${dbRefs.join('、')}。`);
    }
    for (const t of tables) {
      if (t.schema && !dbRefs.includes(t.schema)) {
        fail(`SQL 引用了未添加的库 ${t.schema}；仅可查询 ${dbRefs.join('、')}。`);
      }
    }
    return database || dbRefs[0];
  }

  const dbs = new Set(tableRefs.map((r) => r.database as string));
  const db = database || (dbs.size === 1 ? [...dbs][0] : undefined);
  if (!db) fail('表级引用跨多个库，请在 database 参数中指定目标库。');
  if (database && !dbs.has(database)) fail(`库 ${database} 未添加到对话，禁止查询。`);
  const allowed = new Set(
    tableRefs.filter((r) => r.database === db).map((r) => (r.table as string).toLowerCase())
  );
  if (!allowed.size) fail(`库 ${db} 下没有已添加的表，无法执行自由 SQL。`);
  if (!tables.length) fail('表级引用下必须明确查询已添加的表（FROM / JOIN）。');
  for (const t of tables) {
    if (t.schema && t.schema !== db.toLowerCase()) {
      fail(`SQL 引用了未添加的库 ${t.schema}；仅可查询 ${db}。`);
    }
    if (!allowed.has(t.table)) {
      fail(`SQL 引用了未添加到对话的表 ${t.table}；仅可查询 ${[...allowed].join('、')}。`);
    }
  }
  return db;
}

const FORBIDDEN_AGG_STAGE =
  /^\$(out|merge|changeStream|geoNear|collStats|indexStats|currentOp|documents|listSessions|listLocalSessions|planCacheStats|shardedDataDistribution)$/i;

/** 聚合管道只读校验：单键 $stage、拒绝写阶段与系统状态阶段。 */
export function validateAggregatePipeline(pipeline: any[]): void {
  if (!Array.isArray(pipeline) || pipeline.length === 0 || pipeline.length > 20) {
    fail('pipeline 必须是 1-20 个聚合阶段的数组。');
  }
  for (const stage of pipeline) {
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
      fail('pipeline 的每个阶段必须是形如 {"$match": {...}} 的对象。');
    }
    const keys = Object.keys(stage);
    if (keys.length !== 1 || !keys[0].startsWith('$')) {
      fail('pipeline 的每个阶段必须只有一个以 $ 开头的阶段名。');
    }
    if (FORBIDDEN_AGG_STAGE.test(keys[0])) {
      fail(`聚合阶段 ${keys[0]} 会写入数据或访问系统状态，已被拒绝。`);
    }
    if (keys[0] === '$limit' && (!Number.isFinite(Number(stage.$limit)) || Number(stage.$limit) < 1 || Number(stage.$limit) > 1000)) {
      fail('$limit 必须在 1-1000 之间。');
    }
  }
  if (!pipeline.some((s) => '$limit' in s || '$group' in s || '$count' in s)) {
    fail('聚合管道必须包含 $limit 或 $group / $count 阶段，避免拉取整个集合。');
  }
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
    case 'dbtool_attached': {
      if (!attached.length) {
        return '没有已添加到对话的数据库引用。请右键数据库树节点 →「添加到 AI 对话」。\nNo database references attached. Right-click a connection/database/table in the Database Explorer and choose "添加到 AI 对话".';
      }
      // 附带连接的安全元数据（不含凭据），让模型无需预读结构即可正确构造工具入参
      let conns: any[] = [];
      try {
        conns = (await api.call<any[]>('/api/database/getConnections')) || [];
      } catch {
        /* 连接列表不可用时仅返回引用标识 */
      }
      const connMap = new Map<string, any>(conns.map((c) => [c.id, c]));
      return formatJson({
        references: attached.map((r) => {
          const c = connMap.get(r.connectionId);
          return {
            ...r,
            ...(c?.name ? { connectionName: c.name } : {}),
            ...(c?.type ? { connectionType: c.type } : {}),
            ...(c?.host ? { host: c.host, ...(c.port ? { port: c.port } : {}) } : {}),
          };
        }),
      });
    }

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
      return formatJson((Array.isArray(tables) ? tables : []).map((t) => ({
        name: t.name,
        view: isViewTable(t),
        type: t.type || (isViewTable(t) ? 'VIEW' : 'TABLE'),
        rowCount: t.rowCount,
        columnCount: t.columnCount,
        dataSize: t.dataSize,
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
        length: c.length,
        precision: c.precision,
        scale: c.scale,
        nullable: c.nullable,
        primary: c.isPrimary,
        autoIncrement: c.isAutoIncrement,
        defaultValue: c.defaultValue,
        charset: c.charset,
        comment: c.comment,
      }));
      return formatJson({
        connectionId,
        database,
        table,
        type: info?.type,
        comment: info?.comment,
        rowCount: info?.rowCount,
        dataSize: info?.dataSize,
        columns,
        indexes: info?.indexes,
        foreignKeys: info?.foreignKeys,
      });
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
      const page = Math.min(1000, Math.max(1, Number(args.page) || 1));
      const conn = await connectionOf(api, connectionId);
      const document = isDocumentDb(String(conn?.type || ''));
      const res = await api.call<any>('/api/database/getTableData', {
        id: connectionId,
        database,
        table,
        page,
        pageSize: limit,
      });
      return formatJson({
        connectionId,
        database,
        table,
        page,
        limit,
        total: res?.total,
        rows: document ? res?.data || [] : rowsToObjects(res?.data),
      });
    }

    case 'dbtool_aggregate': {
      const connectionId = String(args.connectionId || '');
      const database = String(args.database || '');
      const table = String(args.table || '');
      const pipeline = args.pipeline;
      if (!connectionId || !database || !table) fail('Missing parameters: connectionId, database, table');
      if (!isWithinScope(attached, { connectionId, database, table })) {
        fail(`集合 ${connectionId}/${database}/${table} 未添加到对话，禁止访问。`);
      }
      validateAggregatePipeline(pipeline);
      const conn = await connectionOf(api, connectionId);
      if (!isDocumentDb(String(conn?.type || ''))) {
        fail('dbtool_aggregate 仅支持文档型数据库（MongoDB）；关系型数据库请使用 dbtool_query。');
      }
      for (const stage of pipeline as any[]) {
        const from = stage?.$lookup?.from;
        if (from && !isWithinScope(attached, { connectionId, database, table: String(from) })) {
          fail(`$lookup 引用了未添加到对话的集合 ${from}。`);
        }
      }
      const rows = await api.call<any[]>('/api/database/aggregate', {
        id: connectionId,
        database,
        table,
        pipeline,
      });
      return formatJson({ connectionId, database, table, rows: rowsToObjects(rows).slice(0, 100) });
    }

    case 'dbtool_query': {
      const connectionId = String(args.connectionId || '');
      const database = args.database ? String(args.database) : undefined;
      const sql = String(args.sql || '');
      const limit = Math.min(1000, Math.max(1, Number(args.limit) || 100));
      if (!connectionId || !sql) fail('Missing parameters: connectionId, sql');
      if (!isReadOnlySql(sql)) {
        fail('仅允许执行单条只读 SQL（SELECT / WITH / EXPLAIN / SHOW / DESC / PRAGMA），写操作已拒绝。');
      }
      const conn = await connectionOf(api, connectionId);
      if (isDocumentDb(String(conn?.type || ''))) {
        fail('文档型数据库（MongoDB）不支持 SQL，请使用 dbtool_aggregate 构造聚合管道。');
      }
      const scopeDb = validateQueryScope(attached, connectionId, database, sql);
      if (!isBoundedQuery(sql)) {
        fail('为避免全表扫描，请写 LIMIT（或 TOP / FETCH FIRST / ROWNUM），或用 GROUP BY / COUNT / SUM 等聚合缩小结果。');
      }
      const result = await api.call<any>('/api/database/executeQuery', {
        id: connectionId,
        sql,
        ...(scopeDb ? { database: scopeDb } : {}),
      });
      return formatJson({ sql, limit, rows: rowsToObjects(result).slice(0, limit) });
    }

    default:
      fail(`未知工具: ${name}`);
  }
}
