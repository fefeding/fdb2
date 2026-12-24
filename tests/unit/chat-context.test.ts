import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detectChatCapability } from '../../packages/vscode/src/chat-capability';
import {
  CHAT_TOOL_DEFINITIONS,
  dedupeRefs,
  hasDatabaseScope,
  isReadOnlySql,
  isWithinScope,
  runChatTool,
  type ChatToolApi,
  type DbChatRef,
} from '../../packages/vscode/src/service/chat-tools-core';
import {
  readAttachments,
  writeAttachments,
} from '../../packages/vscode/src/service/chat-attachments';
import { DbChatContextBuilder } from '../../packages/vscode/src/service/DbChatContextBuilder';

describe('AI 对话宿主能力探测', () => {
  it('CodeBuddy / Trae 私有命令优先', () => {
    expect(detectChatCapability({
      commands: ['tencentcloud.codingcopilot.codeAction', 'workbench.action.chat.open'],
      host: 'CodeBuddy',
    }).adapter).toBe('codebuddy');
    expect(detectChatCapability({
      commands: ['workbench.action.chat.icube.open'],
      host: 'Trae',
    }).adapter).toBe('trae');
  });

  it('官方 VSCode 需要 AI 对话扩展 / 聊天命令才可用', () => {
    const host = 'Visual Studio Code';
    expect(detectChatCapability({
      commands: ['workbench.action.chat.open'],
      host,
      activeExtensions: ['GitHub.Copilot-Chat'],
    }).adapter).toBe('workbench-chat');
    expect(detectChatCapability({
      commands: [],
      host,
    }).available).toBe(false);
  });

  it('其它 fork 保留 workbench 命令时走 workbench-chat，否则退化为剪贴板', () => {
    expect(detectChatCapability({
      commands: ['workbench.action.chat.open'],
      host: 'Cursor',
    }).adapter).toBe('workbench-chat');
    expect(detectChatCapability({
      commands: [],
      host: 'Unknown Fork',
      activeExtensions: ['some.ai.chat'],
    }).adapter).toBe('clipboard');
  });

  it('Cline / Continue 走聚焦输入框 + 粘贴', () => {
    const cap = detectChatCapability({
      commands: ['workbench.action.chat.open', 'cline.focusChatInput', 'editor.action.clipboardPasteAction'],
      host: 'Visual Studio Code',
      activeExtensions: ['saoudrizwan.claude-dev'],
    });
    expect(cap.adapter).toBe('clipboard-focus');
    expect(cap.focusCommand).toBe('cline.focusChatInput');
  });
});

describe('引用作用域与只读 SQL', () => {
  const refs: DbChatRef[] = [
    { connectionId: 'c1', database: 'shop', table: 'orders' },
    { connectionId: 'c1', database: 'shop', table: 'orders' },
    { connectionId: 'c2' },
  ];

  it('去重并检查作用域包含关系', () => {
    expect(dedupeRefs(refs)).toEqual([
      { connectionId: 'c1', database: 'shop', table: 'orders' },
      { connectionId: 'c2' },
    ]);
    expect(isWithinScope(refs, { connectionId: 'c1', database: 'shop', table: 'orders' })).toBe(true);
    expect(isWithinScope(refs, { connectionId: 'c1', database: 'shop', table: 'users' })).toBe(false);
    expect(isWithinScope(refs, { connectionId: 'c2', database: 'any', table: 't' })).toBe(true);
    expect(hasDatabaseScope(refs, 'c1', 'shop')).toBe(false); // 仅表级引用不能自由 SQL
    expect(hasDatabaseScope(refs, 'c2')).toBe(true);
  });

  it('已有更宽泛的引用时折叠被覆盖的子引用', () => {
    expect(dedupeRefs([
      { connectionId: 'c1' },
      { connectionId: 'c1', database: 'shop', table: 'orders' },
    ])).toEqual([{ connectionId: 'c1' }]);
  });

  it('只读 SQL 白名单拒绝写操作、多语句与 CTE 写语句', () => {
    expect(isReadOnlySql('SELECT count(*) FROM orders')).toBe(true);
    expect(isReadOnlySql('  -- comment\nWITH t AS (SELECT 1) SELECT * FROM t; ')).toBe(true);
    expect(isReadOnlySql("SELECT * FROM orders WHERE status = 'delete'")).toBe(true);
    expect(isReadOnlySql('SELECT * FROM orders; DROP TABLE orders')).toBe(false);
    expect(isReadOnlySql('DELETE FROM orders')).toBe(false);
    expect(isReadOnlySql('WITH t AS (SELECT 1) DELETE FROM orders')).toBe(false);
    expect(isReadOnlySql('SELECT * FROM orders INTO OUTFILE "/tmp/x"')).toBe(false);
  });
});

function mockApi(overrides: Record<string, any> = {}): ChatToolApi {
  const responses: Record<string, any> = {
    '/api/database/getConnections': [{ id: 'c1', name: 'local', type: 'sqlite' }],
    '/api/database/getDatabases': ['main'],
    '/api/database/getTables': [
      { name: 'orders', rowCount: 10, comment: '订单' },
      { name: 'sqlite_sequence', rowCount: 0 },
    ],
    '/api/database/getTableInfo': {
      comment: '订单表',
      columns: [{ name: 'id', type: 'INTEGER', isPrimary: true }],
      indexes: [],
    },
    '/api/database/getTableData': { data: [{ id: 1 }], total: 10 },
    '/api/database/executeQuery': [{ cnt: 10 }],
    ...overrides,
  };
  return {
    async call<T = any>(pathname: string): Promise<T> {
      if (!(pathname in responses)) throw new Error(`unexpected path ${pathname}`);
      return responses[pathname] as T;
    },
  };
}

describe('dbtool_* 共享工具执行', () => {
  it('工具定义完整且带输入 schema', () => {
    expect(CHAT_TOOL_DEFINITIONS.map((d) => d.name)).toEqual([
      'dbtool_attached',
      'dbtool_list_databases',
      'dbtool_list_tables',
      'dbtool_describe_table',
      'dbtool_sample_rows',
      'dbtool_query',
    ]);
    for (const def of CHAT_TOOL_DEFINITIONS) {
      expect(def.description.length).toBeGreaterThan(20);
      expect(def.inputSchema.type).toBe('object');
    }
  });

  it('已添加引用可读取结构/样例/只读 SQL，未添加目标被拒绝', async () => {
    const api = mockApi();
    const refs: DbChatRef[] = [{ connectionId: 'c1', database: 'main' }];
    expect(await runChatTool(api, refs, 'dbtool_attached')).toContain('"main"');
    expect(await runChatTool(api, refs, 'dbtool_list_tables', { connectionId: 'c1', database: 'main' }))
      .toContain('"name": "orders"');
    expect(await runChatTool(api, refs, 'dbtool_describe_table', { connectionId: 'c1', database: 'main', table: 'orders' }))
      .toContain('"name": "id"');
    expect(await runChatTool(api, refs, 'dbtool_sample_rows', { connectionId: 'c1', database: 'main', table: 'orders' }))
      .toContain('"id": 1');
    expect(await runChatTool(api, refs, 'dbtool_query', { connectionId: 'c1', database: 'main', sql: 'SELECT count(*) AS cnt FROM orders' }))
      .toContain('"cnt": 10');

    await expect(runChatTool(api, refs, 'dbtool_describe_table', { connectionId: 'c1', database: 'other', table: 'secret' }))
      .rejects.toThrow('未添加到对话');
    await expect(runChatTool(api, refs, 'dbtool_query', { connectionId: 'c1', database: 'main', sql: 'DELETE FROM orders' }))
      .rejects.toThrow('只读');
  });

  it('表级引用不允许列库与自由 SQL', async () => {
    const api = mockApi();
    const refs: DbChatRef[] = [{ connectionId: 'c1', database: 'main', table: 'orders' }];
    await expect(runChatTool(api, refs, 'dbtool_list_databases', { connectionId: 'c1' }))
      .rejects.toThrow('未完整添加');
    await expect(runChatTool(api, refs, 'dbtool_query', { connectionId: 'c1', sql: 'SELECT 1' }))
      .rejects.toThrow('dbtool_sample_rows');
  });
});

describe('引用持久化与上下文构建', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-chat-test-'));
    process.env.DB_TOOL_DATA_DIR = tmp;
  });
  afterEach(() => {
    delete process.env.DB_TOOL_DATA_DIR;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('落盘仅含引用标识，不含凭据', () => {
    writeAttachments([{ connectionId: 'c1', database: 'main', table: 'orders' }]);
    const raw = fs.readFileSync(path.join(tmp, 'fdb2-chat-attachments.json'), 'utf8');
    expect(raw).not.toContain('password');
    expect(readAttachments()).toEqual([{ connectionId: 'c1', database: 'main', table: 'orders' }]);
    writeAttachments([]);
    expect(readAttachments()).toEqual([]);
  });

  it('构建包含连接信息、表结构、样例数据与工具提示的 Markdown', async () => {
    const api = mockApi({
      '/api/database/getConnections': [{ id: 'c1', name: 'prod', type: 'mysql', host: '127.0.0.1', password: 'SECRET' }],
    });
    const builder = new DbChatContextBuilder(api as any);
    const built = await builder.build([{ connectionId: 'c1', database: 'main', table: 'orders' }]);
    expect(built.text).toContain('`main`.`orders`');
    expect(built.text).toContain('订单表');
    expect(built.text).toContain('"id":1');
    expect(built.text).toContain('dbtool_query');
    expect(built.text).not.toContain('SECRET');
    expect(built.refs).toHaveLength(1);
  });
});
