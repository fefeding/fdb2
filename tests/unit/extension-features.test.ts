import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => {
  const configListeners: Array<(e: any) => void> = [];
  const settings: Record<string, any> = { 'ai.enableWrite': false };
  const activeTools = new Map<string, number>();
  return {
    configListeners,
    settings,
    activeTools,
    registerTool: vi.fn((name: string) => {
      activeTools.set(name, (activeTools.get(name) || 0) + 1);
      return { dispose: vi.fn(() => activeTools.set(name, (activeTools.get(name) || 1) - 1)) };
    }),
    showWarningMessage: vi.fn(async () => undefined),
    showInformationMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
    showQuickPick: vi.fn(async () => undefined),
    showInputBox: vi.fn(async () => undefined),
    showSaveDialog: vi.fn(async () => undefined),
    showTextDocument: vi.fn(async () => undefined),
    openTextDocument: vi.fn(async (_opts: any) => ({ getText: () => '', lineCount: 1, uri: { toString: () => 'untitled' } })),
    showOpenDialog: vi.fn(async () => undefined),
    writeText: vi.fn(async () => undefined),
    withProgress: vi.fn(async (_opts: any, task: any) => task()),
    createOutputChannel: vi.fn(() => ({ appendLine: vi.fn(), show: vi.fn(), dispose: vi.fn() })),
    createStatusBarItem: vi.fn(() => ({ show: vi.fn(), hide: vi.fn(), dispose: vi.fn(), text: '', tooltip: '', command: '' })),
  };
});

vi.mock(
  'vscode',
  () => ({
    StatusBarAlignment: { Left: 1 },
    ViewColumn: { Active: -1, Beside: -2 },
    Position: class {},
    Range: class {},
    WorkspaceEdit: class {},
    Uri: { file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }), joinPath: (a: any, ...b: string[]) => ({ fsPath: path.join(a.fsPath || '', ...b) }) },
    CodeLens: class { constructor(public range: any, public command: any) {} },
    EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    MarkdownString: class {},
    LanguageModelTextPart: class {},
    LanguageModelToolResult: class {},
    lm: { registerTool: mocks.registerTool },
    window: {
      activeTextEditor: undefined,
      showWarningMessage: mocks.showWarningMessage,
      showInformationMessage: mocks.showInformationMessage,
      showErrorMessage: mocks.showErrorMessage,
      showQuickPick: mocks.showQuickPick,
      showInputBox: mocks.showInputBox,
      showSaveDialog: mocks.showSaveDialog,
      showTextDocument: mocks.showTextDocument,
      createOutputChannel: mocks.createOutputChannel,
      createStatusBarItem: mocks.createStatusBarItem,
    },
    workspace: {
      workspaceFolders: [],
      openTextDocument: mocks.openTextDocument,
      applyEdit: vi.fn(async () => true),
      onDidChangeConfiguration: (cb: (e: any) => void) => {
        mocks.configListeners.push(cb);
        return { dispose: vi.fn() };
      },
      getConfiguration: () => ({
        get: (key: string, def?: any) => mocks.settings[key] ?? def,
      }),
      fs: { writeFile: vi.fn(async () => undefined), copy: vi.fn(async () => undefined) },
    },
    env: { appName: 'Visual Studio Code', clipboard: { writeText: mocks.writeText } },
    commands: { executeCommand: vi.fn(async () => undefined) },
  }),
  { virtual: true } as any
);

import {
  CHAT_WRITE_TOOL_DEFINITIONS,
  clearWritePreviews,
  fingerprintOf,
  runChatWriteTool,
  validateWriteSql,
} from '../../packages/vscode/src/service/chat-write-tools';
import { DbChatTools } from '../../packages/vscode/src/service/DbChatTools';
import { SqlFileRunner } from '../../packages/vscode/src/service/SqlFileRunner';
import {
  formatResultTable,
  isWriteSql,
  parseSqlHeader,
  splitSqlStatements,
} from '../../packages/vscode/src/service/SqlFileRunner';
import { formatRowsAs } from '../../packages/vscode/src/service/ResultDelivery';
import { buildSshArgs } from '../../packages/vscode/src/service/SshTunnel';
import { clearHistory, loadHistory, recordHistory } from '../../packages/vscode/src/service/QueryHistory';
import { formatDiffMarkdown } from '../../packages/vscode/src/service/SchemaDiff';

describe('AI 受控写闭环', () => {
  const refs = [{ connectionId: 'c1', database: 'main' }];
  const api = {
    async call<T = any>(p: string): Promise<T> {
      if (p === '/api/database/getConnections') {
        return [{ id: 'c1', name: 'local', type: 'sqlite', environment: 'production' }] as any;
      }
      if (p === '/api/database/executeQuery') return [{ affected: 1 }] as any;
      throw new Error(`unexpected path ${p}`);
    },
  };

  beforeEach(() => clearWritePreviews());

  it('风险分级与禁止语句', () => {
    expect(validateWriteSql('INSERT INTO t VALUES (1)').risk).toBe('low');
    expect(validateWriteSql("UPDATE t SET a=1 WHERE id=1").risk).toBe('medium');
    expect(validateWriteSql('UPDATE t SET a=1').risk).toBe('high');
    expect(validateWriteSql('CREATE INDEX i ON t(a)').risk).toBe('medium');
    expect(validateWriteSql('DROP TABLE t').risk).toBe('high');
    expect(() => validateWriteSql('DELETE FROM t; DROP TABLE t')).toThrow('多语句');
    expect(() => validateWriteSql('DROP DATABASE prod')).toThrow('高破坏性');
    expect(() => validateWriteSql('SELECT * FROM t')).toThrow('仅允许 INSERT');
  });

  it('两阶段预览/确认，changeId 一次性且默认拦截生产环境', async () => {
    expect(CHAT_WRITE_TOOL_DEFINITIONS.map((d) => d.name)).toEqual([
      'dbtool_preview_change', 'dbtool_apply_change',
    ]);
    const confirm = vi.fn(async () => true);
    const ctx = { api, refs, confirm };
    const preview = JSON.parse(await runChatWriteTool(ctx, 'dbtool_preview_change', {
      connectionId: 'c1', sql: 'INSERT INTO orders VALUES (1)',
    }).then((r) => r.text));
    expect(preview.risk).toBe('low');
    expect(preview.environment).toBe('production');
    expect(preview.status).toContain('生产环境');
    await expect(runChatWriteTool(ctx, 'dbtool_apply_change', { changeId: preview.changeId }))
      .rejects.toThrow('生产环境默认禁止');
    expect(confirm).not.toHaveBeenCalled();

    const allowed = { ...ctx, allowProduction: true };
    const applied = await runChatWriteTool(allowed, 'dbtool_apply_change', { changeId: preview.changeId });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(applied.applied?.sql).toBe('INSERT INTO orders VALUES (1)');
    await expect(runChatWriteTool(allowed, 'dbtool_apply_change', { changeId: preview.changeId }))
      .rejects.toThrow('不存在或已过期');
  });

  it('用户拒绝确认时不会执行任何 SQL', async () => {
    const p = JSON.parse((await runChatWriteTool(
      { api, refs, confirm: async () => true, allowProduction: true },
      'dbtool_preview_change',
      { connectionId: 'c1', sql: 'DELETE FROM orders WHERE id=1' }
    )).text);
    const out = await runChatWriteTool(
      { api, refs, confirm: async () => false, allowProduction: true },
      'dbtool_apply_change', { changeId: p.changeId }
    );
    expect(out.text).toContain('用户已拒绝');
    expect(out.applied).toBeUndefined();
  });
});

describe('.sql 文件执行helpers', () => {
  it('解析文件头与拆分语句（忽略注释/字符串中的分号）', () => {
    expect(parseSqlHeader('-- @connection: prod\n-- @database: shop\nSELECT 1')).toEqual({
      connection: 'prod', database: 'shop',
    });
    const stmts = splitSqlStatements([
      '-- 注释; 不算',
      "SELECT 'a;b' AS s FROM t; -- 尾注释",
      '/* 块;注释 */',
      'UPDATE t SET a = 1 WHERE id = 2',
    ].join('\n'));
    expect(stmts).toHaveLength(2);
    expect(stmts[0].sql).toContain("SELECT 'a;b' AS s FROM t");
    expect(stmts[1].sql).toContain('UPDATE t SET a = 1');
    expect(stmts[1].line).toBe(4);
  });

  it('区分读写语句与格式化结果表格', () => {
    expect(isWriteSql('SELECT * FROM t LIMIT 1')).toBe(false);
    expect(isWriteSql('WITH a AS (SELECT 1) SELECT * FROM a')).toBe(false);
    expect(isWriteSql('INSERT INTO t VALUES (1)')).toBe(true);
    expect(formatResultTable([{ id: 1, name: 'a' }])).toContain('name');
    expect(formatResultTable([])).toBe('(0 行结果)');
  });
});

describe('结果交付 / SSH 隧道 / 查询历史 / Schema Diff', () => {
  it('四格式导出', () => {
    const rows = [{ id: 1, note: 'a,b' }, { id: 2, note: "it's" }];
    expect(formatRowsAs(rows, 'csv')).toContain('"a,b"');
    expect(formatRowsAs(rows, 'markdown')).toContain('| id | note |');
    expect(JSON.parse(formatRowsAs(rows, 'json'))).toHaveLength(2);
    expect(formatRowsAs(rows, 'sql', { table: 'orders' })).toContain("INSERT INTO `orders` (`id`, `note`) VALUES (1, 'a,b');");
    expect(formatRowsAs(rows, 'sql')).toContain("'it''s'");
  });

  it('SSH 隧道命令参数', () => {
    expect(buildSshArgs({
      sshHost: 'bastion', sshUser: 'deploy', sshPort: 2222,
      identityFile: '/tmp/key', targetHost: '10.0.0.5', targetPort: 3306, localPort: 54321,
    })).toEqual(expect.arrayContaining([
      '-N', '-p', '2222', '-i', '/tmp/key', '-L', '54321:10.0.0.5:3306', 'deploy@bastion',
    ]));
  });

  it('查询历史落盘且不含结果数据', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-hist-'));
    process.env.DB_TOOL_DATA_DIR = tmp;
    try {
      await clearHistory();
      await recordHistory({ at: 1, connectionId: 'c1', sql: 'SELECT 1', durationMs: 5, success: true, source: 'sqlFile' });
      const list = loadHistory();
      expect(list).toHaveLength(1);
      expect(list[0].sql).toBe('SELECT 1');
      expect(fs.readFileSync(path.join(tmp, 'fdb2-query-history.jsonl'), 'utf8')).not.toContain('password');
      await clearHistory();
      expect(loadHistory()).toEqual([]);
    } finally {
      delete process.env.DB_TOOL_DATA_DIR;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Schema Diff Markdown 汇总与迁移 SQL', () => {
    const md = formatDiffMarkdown({
      source: { id: 'c1', database: 'dev' },
      target: { id: 'c2', database: 'prod' },
      addedTables: ['users'],
      droppedTables: ['old_log'],
      modifiedTables: [],
      ddl: ['CREATE TABLE "users" ("id" INT);'],
    });
    expect(md).toContain('需新建表（1）：`users`');
    expect(md).toContain('需删除表（1）：`old_log`');
    expect(md).toContain('CREATE TABLE "users"');
  });
});

describe('Code Review 修复回归', () => {
  const refs = [{ connectionId: 'c1', database: 'main' }];
  const api = {
    async call<T = any>(p: string): Promise<T> {
      if (p === '/api/database/getConnections') {
        return [{ id: 'c1', name: 'local', type: 'sqlite' }] as any;
      }
      if (p === '/api/database/executeQuery') return [{ affected: 1 }] as any;
      throw new Error(`unexpected path ${p}`);
    },
  };

  beforeEach(() => {
    clearWritePreviews();
    mocks.registerTool.mockClear();
    mocks.settings['ai.enableWrite'] = false;
  });

  it('解绑/变更引用后旧 preview changeId 失效，且不同会话不通用', async () => {
    const ctx = { api, refs, confirm: async () => true, allowProduction: true, sessionId: 's1' };
    const preview = JSON.parse((await runChatWriteTool(ctx, 'dbtool_preview_change', {
      connectionId: 'c1', sql: 'INSERT INTO t VALUES (1)',
    })).text);
    expect(fingerprintOf(refs)).toBe('c1|main|');
    // 引用被清空
    await expect(runChatWriteTool({ ...ctx, refs: [] }, 'dbtool_apply_change', { changeId: preview.changeId }))
      .rejects.toThrow('引用在预览后发生变化');
    // 换成另一个库
    await expect(runChatWriteTool({ ...ctx, refs: [{ connectionId: 'c1', database: 'other' }] }, 'dbtool_apply_change', { changeId: preview.changeId }))
      .rejects.toThrow('引用在预览后发生变化');
    // 跨会话不可用
    await expect(runChatWriteTool({ ...ctx, sessionId: 's2' }, 'dbtool_apply_change', { changeId: preview.changeId }))
      .rejects.toThrow('不存在或已过期');
    // 原会话仍可执行
    const ok = await runChatWriteTool(ctx, 'dbtool_apply_change', { changeId: preview.changeId });
    expect(ok.applied?.sql).toBe('INSERT INTO t VALUES (1)');
  });

  it('EXPLAIN ANALYZE 写语句与 CALL/DO 等非 SELECT 不再被当成只读', () => {
    for (const sql of [
      'EXPLAIN ANALYZE DELETE FROM t',
      'CALL refresh_all()',
      'EXEC sp_executesql N\'DROP TABLE t\'',
      'DO $$ BEGIN DELETE FROM t; END $$',
    ]) {
      expect(isWriteSql(sql)).toBe(true);
      expect(() => validateWriteSql(sql)).toThrow();
    }
    expect(isWriteSql('EXPLAIN SELECT * FROM t LIMIT 1')).toBe(false);
  });

  it('写工具仅启用时注册，配置切换即时增删工具与上下文', () => {
    const active = () => [...mocks.activeTools.entries()].filter(([, n]) => n > 0).map(([k]) => k);
    const tools = new DbChatTools({} as any);
    expect(active()).toHaveLength(7);
    expect(active()).not.toContain('dbtool_preview_change');
    mocks.settings['ai.enableWrite'] = true;
    for (const cb of mocks.configListeners) {
      cb({ affectsConfiguration: (key: string) => key === 'dbtool.ai.enableWrite' });
    }
    expect(active()).toHaveLength(9);
    expect(active()).toContain('dbtool_preview_change');
    expect(active()).toContain('dbtool_apply_change');
    mocks.settings['ai.enableWrite'] = false;
    for (const cb of mocks.configListeners) {
      cb({ affectsConfiguration: (key: string) => key === 'dbtool.ai.enableWrite' });
    }
    expect(active()).toHaveLength(7);
    expect(active()).not.toContain('dbtool_preview_change');
    tools.dispose();
  });

  it('大 SQL 文件隐藏语句级 CodeLens，避免刷屏与卡顿', () => {
    const runner = new SqlFileRunner({} as any, {} as any, {} as any);
    const lenses = (runner.codeLensProvider as any).provideCodeLenses({
      languageId: 'sql',
      lineCount: 2500,
      getText: () => 'SELECT 1;\n'.repeat(2500),
      uri: { toString: () => 'file:///big.sql' },
    });
    expect(lenses.length).toBeLessThanOrEqual(5);
    expect(lenses.some((l: any) => l.command?.title.includes('已隐藏语句级按钮'))).toBe(true);
    runner.dispose();
  });
});
