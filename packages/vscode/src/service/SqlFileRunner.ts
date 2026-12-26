/**
 * .sql 文件原生执行与报错自愈：
 * - CodeLens：执行全部 / 执行单条 / 绑定连接 / 让 AI 解释上次错误；
 * - 文件头 `-- @connection: <名称或ID>`、`-- @database: <库名>` 绑定目标；
 * - 只读语句走后端 executeQuery，写语句走统一的只读/生产/人工确认策略；
 * - 结果输出到专用 OutputChannel，错误可一键回灌 AI 对话。
 */
import * as vscode from 'vscode';
import type { DatabaseBridge } from './DatabaseBridge';
import type { DbChatTools } from './DbChatTools';
import type { ChatContextBridge } from './ChatContextBridge';
import type { BuiltChatContext } from './chat-prompt';
import { validateWriteSql } from './chat-write-tools';

export interface SqlBinding {
  connectionId: string;
  database?: string;
}

export interface SqlStatement {
  sql: string;
  line: number;
}

const MAX_LENS_LINES = 2000;
const MAX_STATEMENT_LENSES = 100;

export interface SqlRunRecord {
  uri: string;
  connectionId: string;
  database?: string;
  sql: string;
  rows: any[];
  durationMs: number;
  error?: string;
  at: number;
}

/** 解析文件头 `-- @connection: xxx` / `-- @database: xxx` */
export function parseSqlHeader(text: string): { connection?: string; database?: string } {
  const head = text.split(/\r?\n/).slice(0, 20);
  const out: { connection?: string; database?: string } = {};
  for (const line of head) {
    const c = line.match(/^\s*--\s*@connection:\s*(.+?)\s*$/i);
    if (c) out.connection = c[1];
    const d = line.match(/^\s*--\s*@database:\s*(.+?)\s*$/i);
    if (d) out.database = d[1];
  }
  return out;
}

/** 按分号拆分 SQL，忽略注释与字符串字面量中的分号，并记录起始行号。 */
export function splitSqlStatements(text: string): SqlStatement[] {
  const out: SqlStatement[] = [];
  let buf = '';
  let line = 1;
  let startLine = 1;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  const flush = () => {
    const sql = buf.trim();
    if (sql && !/^(--.*|\/\*[\s\S]*\*\/)$/.test(sql)) out.push({ sql, line: startLine });
    buf = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '\n') {
      line++;
      if (inLineComment) {
        inLineComment = false;
        buf += '\n';
        continue;
      }
    }
    if (inLineComment) { buf += ' '; continue; }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; buf += '  '; i++; }
      else buf += ch === '\n' ? '\n' : ' ';
      continue;
    }
    if (inSingle || inDouble || inBacktick) {
      buf += ch;
      const quote = inSingle ? "'" : inDouble ? '"' : '`';
      if (ch === quote) {
        if (next === quote) { buf += next; i++; }
        else if (inSingle) inSingle = false;
        else if (inDouble) inDouble = false;
        else inBacktick = false;
      }
      continue;
    }
    if (ch === '-' && next === '-') { inLineComment = true; buf += '  '; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; buf += '  '; i++; continue; }
    if (ch === "'") { inSingle = true; buf += ch; continue; }
    if (ch === '"') { inDouble = true; buf += ch; continue; }
    if (ch === '`') { inBacktick = true; buf += ch; continue; }
    if (ch === ';') {
      flush();
      startLine = line;
      continue;
    }
    if (!buf.trim()) startLine = line;
    buf += ch;
  }
  flush();
  return out;
}

function normalizeSqlForClassify(sql: string): string {
  return String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, '``');
}

/** EXPLAIN ANALYZE 后接写语句会真实执行修改，不能因以 EXPLAIN 开头被当成只读。 */
const EXPLAIN_WRITE = /\bexplain\b[\s\S]*\b(insert|update|delete|drop|alter|create|truncate|replace|merge)\b/i;
/** 过程调用 / 数据加载等非 SELECT 语句也不得绕过写策略直接执行。 */
const LEADING_NON_SELECT = /^\s*(call|exec|execute|do|copy|attach|detach|vacuum|reindex|load\s+data|grant|revoke|set)\b/i;

/** 判断是否为写 SQL（复用 AI 写工具的语句校验，只读语句会以特定消息抛出）。 */
export function isWriteSql(sql: string): boolean {
  const normalized = normalizeSqlForClassify(sql);
  if (EXPLAIN_WRITE.test(normalized) || LEADING_NON_SELECT.test(normalized)) {
    return true; // 进入写策略后会被 validateWriteSql 明确拒绝，不会静默执行
  }
  try {
    validateWriteSql(sql);
    return true;
  } catch (e: any) {
    const msg = String(e?.message || '');
    if (msg.includes('仅允许 INSERT') || msg.includes('只读查询')) return false;
    throw e; // 多语句 / 危险语句仍应阻止执行
  }
}

export function formatResultTable(rows: any[], maxRows = 200): string {
  if (!Array.isArray(rows) || rows.length === 0) return '(0 行结果)';
  const objects = rows.map((r) =>
    r && typeof r === 'object' && !Array.isArray(r) ? r : { result: r }
  );
  const columns = Array.from(new Set(objects.flatMap((r) => Object.keys(r))));
  const shown = objects.slice(0, maxRows).map((r) => columns.map((c) => {
    const v = r[c];
    return v === null || v === undefined ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }));
  const widths = columns.map((c, i) => Math.max(c.length, ...shown.map((row) => row[i].length)));
  const line = (cells: string[]) => cells.map((v, i) => v.padEnd(widths[i])).join(' | ');
  const out = [line(columns), line(widths.map((w) => '-'.repeat(Math.min(w, 60)))), ...shown.map(line)];
  if (objects.length > maxRows) out.push(`... (仅显示前 ${maxRows} 行，共 ${objects.length} 行)`);
  return out.join('\n');
}

export class SqlFileRunner implements vscode.Disposable {
  readonly output = vscode.window.createOutputChannel('fdb2 SQL Results');
  private readonly lenses: vscode.CodeLensProvider;
  private readonly lensEmitter = new vscode.EventEmitter<void>();
  private readonly configListener: vscode.Disposable;
  private readonly results = new Map<string, SqlRunRecord>();
  private lastError?: SqlRunRecord;

  constructor(
    private readonly bridge: DatabaseBridge,
    private readonly chatTools: DbChatTools,
    private readonly chatBridge: ChatContextBridge,
    private readonly onRecord?: (record: SqlRunRecord) => void
  ) {
    this.lenses = {
      onDidChangeCodeLenses: this.lensEmitter.event,
      provideCodeLenses: (doc) => this.provideCodeLenses(doc),
    } as vscode.CodeLensProvider;
    this.configListener = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('dbtool.sql.statementCodeLens')) this.refreshCodeLenses();
    });
  }

  get codeLensProvider(): vscode.CodeLensProvider {
    return this.lenses;
  }

  refreshCodeLenses(): void {
    this.lensEmitter.fire();
  }

  private async resolveBinding(doc: vscode.TextDocument): Promise<SqlBinding | undefined> {
    const header = parseSqlHeader(doc.getText());
    const conns = (await this.bridge.call<any[]>('/api/database/getConnections')) || [];
    const match = (v?: string) =>
      v ? conns.find((c) => c.id === v || c.name === v || String(c.id) === String(v)) : undefined;
    const conn = match(header.connection);
    if (conn) return { connectionId: String(conn.id), ...(header.database ? { database: header.database } : {}) };
    if (header.connection) {
      throw new Error(`文件头 @connection: ${header.connection} 未匹配到已保存的连接。`);
    }
    // 未绑定：弹快速选择，并询问是否写入文件头以便下次免选
    if (conns.length === 0) throw new Error('请先添加一个数据库连接。');
    const pick = await vscode.window.showQuickPick(
      conns.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}`, id: String(c.id) })),
      { placeHolder: '选择执行此 SQL 的连接' }
    );
    if (!pick) return undefined;
    const save = await vscode.window.showInformationMessage(
      `把连接「${pick.label}」写入 ${doc.fileName.split('/').pop()} 文件头？`,
      '写入文件头',
      '仅本次'
    );
    if (save === '写入文件头') {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(doc.uri, new vscode.Position(0, 0), `-- @connection: ${pick.label}\n`);
      await vscode.workspace.applyEdit(edit);
    }
    return { connectionId: pick.id };
  }

  /** 绑定当前 .sql 文件头（连接 + 可选数据库）。 */
  async bindCurrentFile(): Promise<void> {
    const doc = vscode.window.activeTextEditor?.document;
    if (!doc || doc.languageId !== 'sql') {
      vscode.window.showWarningMessage('请先打开一个 .sql 文件。');
      return;
    }
    const conns = (await this.bridge.call<any[]>('/api/database/getConnections')) || [];
    if (!conns.length) {
      vscode.window.showWarningMessage('请先添加一个数据库连接。');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      conns.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}`, conn: c })),
      { placeHolder: '选择绑定到该 SQL 文件的连接' }
    );
    if (!pick) return;
    let database: string | undefined;
    try {
      const dbs = (await this.bridge.call<any[]>('/api/database/getDatabases', { id: pick.conn.id })) || [];
      const names = dbs.map((d) => (typeof d === 'string' ? d : d?.name)).filter(Boolean);
      if (names.length > 1) database = await vscode.window.showQuickPick(names, { placeHolder: '选择默认数据库（可取消）' });
      else if (names.length === 1) database = names[0];
    } catch { /* 部分连接无需选择库 */ }
    const text = doc.getText();
    const lines = text.split(/\r?\n/);
    let connIdx = lines.findIndex((l) => /^\s*--\s*@connection:/i.test(l));
    let dbIdx = lines.findIndex((l) => /^\s*--\s*@database:/i.test(l));
    if (connIdx < 0) { lines.unshift(`-- @connection: ${pick.label}`); connIdx = 0; dbIdx = dbIdx < 0 ? -1 : dbIdx + 1; }
    else lines[connIdx] = `-- @connection: ${pick.label}`;
    if (database) {
      if (dbIdx < 0) { lines.splice(connIdx + 1, 0, `-- @database: ${database}`); }
      else lines[dbIdx] = `-- @database: ${database}`;
    } else if (dbIdx >= 0) {
      lines.splice(dbIdx, 1);
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), lines.join('\n'));
    await vscode.workspace.applyEdit(edit);
    this.refreshCodeLenses();
    vscode.window.showInformationMessage(`已绑定 ${doc.fileName.split('/').pop()} → ${pick.label}${database ? ' / ' + database : ''}`);
  }

  /** 执行当前文件全部语句，或指定行/选中文本。 */
  async run(opts: { uri?: vscode.Uri; line?: number; selection?: string } = {}): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const doc = opts.uri
      ? await vscode.workspace.openTextDocument(opts.uri)
      : editor?.document;
    if (!doc || doc.languageId !== 'sql') {
      vscode.window.showWarningMessage('请打开一个 .sql 文件再执行。');
      return;
    }
    let binding: SqlBinding | undefined;
    try {
      binding = await this.resolveBinding(doc);
    } catch (e: any) {
      vscode.window.showErrorMessage(e?.message || String(e));
      return;
    }
    if (!binding) return;

    const all = splitSqlStatements(doc.getText());
    let statements = all;
    if (opts.selection) statements = splitSqlStatements(opts.selection);
    else if (opts.line !== undefined) statements = all.filter((s) => s.line === opts.line);
    if (!statements.length) {
      vscode.window.showInformationMessage('没有可执行的 SQL 语句。');
      return;
    }

    this.output.show(true);
    this.output.appendLine(`\n=== ${new Date().toLocaleString()} · ${binding.connectionId}${binding.database ? '/' + binding.database : ''} · ${statements.length} 条语句 ===`);
    let ok = 0;
    let failed = 0;
    for (const stmt of statements) {
      const start = Date.now();
      try {
        const write = isWriteSql(stmt.sql);
        const result = write
          ? await this.chatTools.authorizeAndRunWrite(binding.connectionId, binding.database, stmt.sql)
          : await this.bridge.call('/api/database/executeQuery', {
              id: binding.connectionId,
              sql: stmt.sql,
              ...(binding.database ? { database: binding.database } : {}),
            });
        const rows = Array.isArray(result) ? result : [];
        const durationMs = Date.now() - start;
        const record: SqlRunRecord = {
          uri: doc.uri.toString(),
          connectionId: binding.connectionId,
          database: binding.database,
          sql: stmt.sql,
          rows,
          durationMs,
          at: Date.now(),
        };
        this.results.set(doc.uri.toString(), record);
        this.lastError = undefined;
        this.onRecord?.(record);
        this.output.appendLine(`\n-- 行 ${stmt.line} · ${durationMs}ms · ${rows.length} 行${write ? ' · 写操作' : ''}`);
        this.output.appendLine(stmt.sql);
        this.output.appendLine(formatResultTable(rows));
        ok++;
      } catch (e: any) {
        const message = e?.message || String(e);
        const durationMs = Date.now() - start;
        const record: SqlRunRecord = {
          uri: doc.uri.toString(),
          connectionId: binding.connectionId,
          database: binding.database,
          sql: stmt.sql,
          rows: [],
          durationMs,
          error: message,
          at: Date.now(),
        };
        this.results.set(doc.uri.toString(), record);
        this.lastError = record;
        this.onRecord?.(record);
        this.output.appendLine(`\n-- 行 ${stmt.line} · 失败 (${durationMs}ms)`);
        this.output.appendLine(stmt.sql);
        this.output.appendLine(`ERROR: ${message}`);
        failed++;
        const pick = await vscode.window.showErrorMessage(`SQL 执行失败：${message.slice(0, 300)}`, '让 AI 解释');
        if (pick === '让 AI 解释') await this.explainLastError();
      }
    }
    this.output.appendLine(`\n=== 完成：成功 ${ok} / 失败 ${failed} ===`);
  }

  /** 把最近一次 SQL 与报错信息作为轻量引用回灌 AI 对话（不预查库）。 */
  async explainLastError(): Promise<void> {
    const err = this.lastError;
    if (!err) {
      vscode.window.showInformationMessage('当前没有最近的 SQL 报错可解释。');
      return;
    }
    const context: BuiltChatContext = {
      name: 'SQL 错误上下文',
      title: 'SQL 错误上下文',
      text: [
        '# SQL 执行报错',
        '',
        `连接：${err.connectionId}${err.database ? ' / ' + err.database : ''}`,
        '',
        '```sql',
        err.sql,
        '```',
        '',
        `错误信息：${err.error}`,
        '',
        '请按需调用 dbtool_describe_table / dbtool_attached / dbtool_query 检查表结构与数据，解释错误原因并给出修正后的 SQL；如需写操作请先 dbtool_preview_change。',
      ].join('\n'),
      refs: [{ connectionId: err.connectionId, ...(err.database ? { database: err.database } : {}) }],
      toolHint: '',
    };
    await this.chatBridge.attachToChat(context, { nativeTools: this.chatTools.nativeTools });
  }

  getLastResult(uri?: vscode.Uri): SqlRunRecord | undefined {
    return this.results.get(uri?.toString() || vscode.window.activeTextEditor?.document.uri.toString() || '');
  }

  private provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (doc.languageId !== 'sql') return [];
    const top = new vscode.Range(0, 0, 0, 0);
    const lenses: vscode.CodeLens[] = [
      new vscode.CodeLens(top, { title: '▶ 执行全部 SQL', command: 'dbtool.runSqlFile', arguments: [{ uri: doc.uri }] }),
      new vscode.CodeLens(top, { title: '🔗 绑定连接', command: 'dbtool.bindSqlFile' }),
      new vscode.CodeLens(top, { title: '🤖 解释上次错误', command: 'dbtool.explainSqlError' }),
    ];
    // 大文件避免为每条语句生成 CodeLens 造成卡顿与刷屏
    const enabled = vscode.workspace.getConfiguration('dbtool').get<boolean>('sql.statementCodeLens', true);
    if (!enabled || doc.lineCount > MAX_LENS_LINES) {
      if (enabled) {
        lenses.push(new vscode.CodeLens(top, {
          title: `⚠️ 文件超过 ${MAX_LENS_LINES} 行，已隐藏语句级按钮`,
          command: 'dbtool.bindSqlFile',
        }));
      }
      return lenses;
    }
    const stmts = splitSqlStatements(doc.getText());
    for (const stmt of stmts.slice(0, MAX_STATEMENT_LENSES)) {
      const range = new vscode.Range(stmt.line - 1, 0, stmt.line - 1, 0);
      lenses.push(new vscode.CodeLens(range, {
        title: '▶ 执行此语句',
        command: 'dbtool.runSqlFile',
        arguments: [{ uri: doc.uri, line: stmt.line }],
      }));
    }
    if (stmts.length > MAX_STATEMENT_LENSES) {
      lenses.push(new vscode.CodeLens(top, {
        title: `⚠️ 仅显示前 ${MAX_STATEMENT_LENSES} 条语句的执行按钮`,
        command: 'dbtool.bindSqlFile',
      }));
    }
    return lenses;
  }

  dispose(): void {
    this.configListener.dispose();
    this.lensEmitter.dispose();
    this.output.dispose();
  }
}
