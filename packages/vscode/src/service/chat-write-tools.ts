/**
 * AI 受控写闭环（仅扩展宿主注册，MCP 子进程不暴露写工具，避免无人确认的写操作）。
 *
 * 两段式协议：
 *   1. dbtool_preview_change：校验 SQL、识别风险与环境，返回 changeId + SQL + 风险说明，不执行；
 *   2. dbtool_apply_change：按 changeId 取回预览 SQL，经宿主 modal 确认与环境/只读策略校验后执行。
 *
 * changeId 一次性、10 分钟过期，防止模型把预览过的低风险 SQL 替换成别的语句后直接执行。
 */
import type { ChatToolApi, DbChatRef } from './chat-tools-core';
import { dedupeRefs, hasDatabaseScope, isWithinScope, refKey } from './chat-tools-core';

export type WriteRisk = 'low' | 'medium' | 'high';

export interface WriteChange {
  changeId: string;
  connectionId: string;
  database?: string;
  sql: string;
  risk: WriteRisk;
  environment: string;
  readOnly: boolean;
  /** 预览时已添加引用的指纹；apply 时引用集合变化则作废，防止解绑后仍执行写操作 */
  scopeFingerprint: string;
  createdAt: number;
}

export interface ChatWriteToolDefinition {
  name: string;
  invocationMessage: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, any>; required?: string[] };
  confirmation?: string;
}

export const CHAT_WRITE_TOOL_DEFINITIONS: ChatWriteToolDefinition[] = [
  {
    name: 'dbtool_preview_change',
    invocationMessage: '预览 AI 提出的数据库变更',
    description:
      'Preview a single write SQL statement (INSERT/UPDATE/DELETE/CREATE/ALTER/DROP) against attached references. Returns a changeId, risk level and environment label. Does NOT execute anything. Call this before dbtool_apply_change.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        database: { type: 'string' },
        sql: { type: 'string', description: 'Single write SQL statement' },
      },
      required: ['connectionId', 'sql'],
    },
  },
  {
    name: 'dbtool_apply_change',
    invocationMessage: '请求执行已预览的数据库变更',
    description:
      'Execute a previously previewed write change by changeId. The user must explicitly approve a modal confirmation dialog before execution. Production or read-only connections are blocked by policy.',
    inputSchema: {
      type: 'object',
      properties: {
        changeId: { type: 'string', description: 'changeId returned by dbtool_preview_change' },
      },
      required: ['changeId'],
    },
    confirmation:
      '该操作会修改数据库。请在弹出的确认框中核对连接、环境与完整 SQL 后再决定是否执行。',
  },
];

export interface ChatWriteContext {
  api: ChatToolApi;
  refs: DbChatRef[];
  /** 宿主侧 modal 确认，返回 true 才执行 */
  confirm: (change: WriteChange) => Promise<boolean>;
  /** 是否允许对生产环境执行写操作（默认 false） */
  allowProduction?: boolean;
  /** 宿主会话标识：不同会话的 changeId 不通用 */
  sessionId?: string;
}

const previewCache = new Map<string, WriteChange>();
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEWS = 100;

const ABSOLUTELY_FORBIDDEN =
  /\b(drop\s+(?:database|schema)|create\s+(?:user|login|role|database|schema)|grant\b|revoke\b|exec\b|execute\b|call\b|attach\b|detach\b|outfile\b|dumpfile\b|load_file\b|writable_schema\b|shutdown\b|kill\b)\b/i;
const WRITE_PREFIX = /^(insert|update|delete|create|alter|drop|truncate|replace|merge|comment|rename)\b/i;

function fail(message: string): never {
  throw new Error(message);
}

function json(value: any): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** 去掉注释与字符串字面量后校验单条写语句。 */
export function validateWriteSql(sql: string): { risk: WriteRisk } {
  const cleaned = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, '``')
    .replace(/\[[^\]]*\]/g, '[]')
    .trim()
    .replace(/;+\s*$/, '')
    .trim();
  if (!cleaned) fail('SQL 不能为空。');
  if (cleaned.includes(';')) fail('一次只能执行一条写 SQL 语句，禁止多语句拼接。');
  if (!WRITE_PREFIX.test(cleaned)) fail('仅允许 INSERT / UPDATE / DELETE / CREATE / ALTER / DROP / TRUNCATE 等写语句；只读查询请用 dbtool_query。');
  if (ABSOLUTELY_FORBIDDEN.test(cleaned)) {
    fail('包含高破坏性或权限类语句（如 DROP DATABASE、GRANT、EXEC、INTO OUTFILE），已被拒绝。');
  }

  let risk: WriteRisk = 'low';
  if (/^(drop|truncate|alter|rename|replace)\b/i.test(cleaned)) risk = 'high';
  else if (/^(update|delete)\b/i.test(cleaned)) {
    risk = /\bwhere\b/i.test(cleaned) ? 'medium' : 'high';
  } else if (/^create\b/i.test(cleaned)) {
    risk = /^create\s+(?:index|unique\s+index|view|table)\b/i.test(cleaned) ? 'medium' : 'high';
  }
  return { risk };
}

/** 提取写语句的目标表名（含可选 schema 前缀），用于表级授权校验。 */
export function extractWriteTarget(sql: string): { schema?: string; table: string } | null {
  const cleaned = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  const match = cleaned.match(
    /\b(?:insert\s+into|update|delete\s+from|create\s+(?:table|view|unique\s+index\s+\w+\s+on|index\s+\w+\s+on)|alter\s+table|drop\s+table|truncate\s+table|rename\s+table)\s+([`"\[]?[\w$]+[`"\]]?(?:\s*\.\s*[`"\[]?[\w$]+[`"\]]?)?)/i
  );
  if (!match) return null;
  const parts = match[1].replace(/\s+/g, '').split('.').map((p) => p.replace(/[`"\[\]]/g, '').trim());
  const table = parts[parts.length - 1];
  if (!table) return null;
  const schema = parts.length > 1 ? parts[parts.length - 2] : undefined;
  return { ...(schema ? { schema } : {}), table };
}

/** 已添加引用的集合指纹，用于把预览 changeId 绑定到当时的授权范围。 */
export function fingerprintOf(refs: DbChatRef[]): string {
  return dedupeRefs(refs).map(refKey).sort().join('|');
}

function nextChangeId(): string {
  return `chg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cacheKey(sessionId: string | undefined, changeId: string): string {
  return `${sessionId || 'default'}::${changeId}`;
}

function pruneCache(): void {
  const now = Date.now();
  for (const [id, change] of previewCache) {
    if (now - change.createdAt > PREVIEW_TTL_MS) previewCache.delete(id);
  }
  while (previewCache.size > MAX_PREVIEWS) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
}

export interface ChatWriteResult {
  text: string;
  /** 已执行变更，宿主可据此刷新树 */
  applied?: WriteChange;
}

/** 执行单个写工具调用；confirm 回调由宿主注入并负责用户确认。 */
export async function runChatWriteTool(
  ctx: ChatWriteContext,
  name: string,
  input: any = {}
): Promise<ChatWriteResult> {
  const args = input && typeof input === 'object' ? input : {};
  const attached = dedupeRefs(ctx.refs);
  pruneCache();

  switch (name) {
    case 'dbtool_preview_change': {
      const connectionId = String(args.connectionId || '');
      const database = args.database ? String(args.database) : undefined;
      const sql = String(args.sql || '').trim();
      if (!connectionId || !sql) fail('Missing parameters: connectionId, sql');
      const { risk } = validateWriteSql(sql);
      const conns = (await ctx.api.call<any[]>('/api/database/getConnections')) || [];
      const conn = conns.find((c) => c?.id === connectionId);
      const scopeDb =
        database ||
        attached.find((r) => r.connectionId === connectionId && r.database)?.database ||
        conn?.database ||
        undefined;
      const target = extractWriteTarget(sql);
      if (target?.schema && scopeDb && target.schema.toLowerCase() !== scopeDb.toLowerCase()) {
        fail(`写语句引用了未添加的库 ${target.schema}；仅可变更 ${scopeDb}。`);
      }
      const allowed =
        hasDatabaseScope(attached, connectionId, scopeDb) ||
        (!!target && isWithinScope(attached, {
          connectionId,
          ...(scopeDb ? { database: scopeDb } : {}),
          table: target.table,
        }));
      if (!allowed) {
        fail(`连接 ${connectionId}${scopeDb ? '/' + scopeDb : ''} 或目标表 ${target?.table || ''} 未添加到对话，禁止变更。`);
      }
      const environment = String(conn?.environment || '');
      const readOnly = !!conn?.readOnly;
      const change: WriteChange = {
        changeId: nextChangeId(),
        connectionId,
        ...(database ? { database } : conn?.database ? { database: conn.database } : {}),
        sql,
        risk,
        environment,
        readOnly,
        scopeFingerprint: fingerprintOf(ctx.refs),
        createdAt: Date.now(),
      };
      previewCache.set(cacheKey(ctx.sessionId, change.changeId), change);
      const blocked =
        readOnly
          ? '该连接已开启只读模式，执行会被拒绝。'
          : environment === 'production' && !ctx.allowProduction
            ? '该连接标记为生产环境（production），默认禁止 AI 写操作。'
            : '调用 dbtool_apply_change 并传入此 changeId，用户确认后才会真正执行。';
      return {
        text: json({
          changeId: change.changeId,
          connectionId,
          ...(change.database ? { database: change.database } : {}),
          risk,
          environment: environment || 'unspecified',
          readOnly,
          sql,
          status: blocked,
        }),
      };
    }

    case 'dbtool_apply_change': {
      const changeId = String(args.changeId || '');
      const key = cacheKey(ctx.sessionId, changeId);
      const change = previewCache.get(key);
      if (!change) fail('changeId 不存在或已过期（10 分钟），请重新调用 dbtool_preview_change。');
      const currentFingerprint = fingerprintOf(ctx.refs);
      if (!currentFingerprint || change.scopeFingerprint !== currentFingerprint) {
        fail('已添加的数据库引用在预览后发生变化或已被清除，请重新调用 dbtool_preview_change 授权后再执行。');
      }
      const targetNow = extractWriteTarget(change.sql);
      const scopeDbNow = change.database || attached.find((r) => r.connectionId === change.connectionId && r.database)?.database;
      if (targetNow?.schema && scopeDbNow && targetNow.schema.toLowerCase() !== scopeDbNow.toLowerCase()) {
        fail(`写语句引用了未添加的库 ${targetNow.schema}，已被拒绝。`);
      }
      if (
        !hasDatabaseScope(attached, change.connectionId, scopeDbNow) &&
        !(targetNow && isWithinScope(attached, {
          connectionId: change.connectionId,
          ...(scopeDbNow ? { database: scopeDbNow } : {}),
          table: targetNow.table,
        }))
      ) {
        fail(`连接 ${change.connectionId} 或目标表 ${targetNow?.table || ''} 已不在已添加引用中，禁止变更。`);
      }
      if (change.readOnly) fail('该连接开启了只读模式，AI 写操作已被拒绝。');
      if (change.environment === 'production' && !ctx.allowProduction) {
        fail('生产环境默认禁止 AI 写操作；如需开启请在设置中启用 dbtool.ai.allowProductionWrite。');
      }
      previewCache.delete(key); // 通过策略校验后一次性消费
      const approved = await ctx.confirm(change);
      if (!approved) return { text: '用户已拒绝该数据库变更，未执行任何操作。' };
      const result = await ctx.api.call<any>('/api/database/executeQuery', {
        id: change.connectionId,
        sql: change.sql,
        ...(change.database ? { database: change.database } : {}),
      });
      return {
        text: json({ applied: true, changeId, sql: change.sql, result }),
        applied: change,
      };
    }

    default:
      fail(`未知写工具: ${name}`);
  }
}

/** 仅供测试/诊断：清空待确认变更缓存。 */
export function clearWritePreviews(): void {
  previewCache.clear();
}
