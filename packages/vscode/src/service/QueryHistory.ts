/**
 * 查询历史与慢查询面板：
 * - 本地 JSONL 记录 SQL（不含结果行与凭据），供重跑 / 复制 / 交给 AI 优化；
 * - 慢查询直接接入后端已采集的 /api/database/getSlowQueries。
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { dataDir } from './chat-attachments';
import type { DatabaseBridge } from './DatabaseBridge';
import type { ChatContextBridge } from './ChatContextBridge';
import type { DbChatTools } from './DbChatTools';
import type { BuiltChatContext } from './chat-prompt';

export interface QueryHistoryEntry {
  at: number;
  connectionId: string;
  database?: string;
  sql: string;
  durationMs: number;
  success: boolean;
  error?: string;
  rowCount?: number;
  source?: 'sqlFile' | 'webview';
}

const MAX_ENTRIES = 500;
const TRIM_BYTES = 1024 * 1024; // 超过 1MB 才做一次异步裁剪，避免每次查询都全量读写
let appendQueue: Promise<void> = Promise.resolve();

function historyFile(): string {
  return path.join(dataDir(), 'fdb2-query-history.jsonl');
}

export function loadHistory(limit = 100): QueryHistoryEntry[] {
  try {
    const lines = fs.readFileSync(historyFile(), 'utf8').split(/\r?\n/).filter(Boolean);
    const entries: QueryHistoryEntry[] = [];
    for (const line of lines.slice(-MAX_ENTRIES)) {
      try { entries.push(JSON.parse(line)); } catch { /* 忽略损坏行 */ }
    }
    return entries.reverse().slice(0, limit);
  } catch {
    return [];
  }
}

/** 异步串行追加，避免同步全量重写阻塞 UI 线程；仅在文件超过阈值时异步裁剪。 */
export function recordHistory(entry: QueryHistoryEntry): Promise<void> {
  const line = JSON.stringify(entry) + '\n';
  appendQueue = appendQueue.then(async () => {
    const file = historyFile();
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.appendFile(file, line, { encoding: 'utf8', mode: 0o600 });
    const stat = await fs.promises.stat(file);
    if (stat.size <= TRIM_BYTES) return;
    const lines = (await fs.promises.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean).slice(-MAX_ENTRIES);
    const tmp = `${file}.tmp`;
    await fs.promises.writeFile(tmp, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.promises.rename(tmp, file);
  }).catch((e) => {
    console.error('[fdb2] 记录查询历史失败:', e);
  });
  return appendQueue;
}

export function clearHistory(): Promise<void> {
  appendQueue = appendQueue.then(() => {
    try { fs.unlinkSync(historyFile()); } catch { /* ignore */ }
  });
  return appendQueue;
}

export async function showQueryHistory(
  bridge: DatabaseBridge,
  chatBridge: ChatContextBridge,
  chatTools: DbChatTools
): Promise<void> {
  const entries = loadHistory(100);
  if (!entries.length) {
    vscode.window.showInformationMessage('暂无查询历史。');
    return;
  }
  const pick = await vscode.window.showQuickPick(
    entries.map((e) => ({
      label: `${e.success ? '✓' : '✗'} ${e.sql.replace(/\s+/g, ' ').slice(0, 120)}`,
      description: `${e.connectionId}${e.database ? '/' + e.database : ''} · ${e.durationMs}ms · ${new Date(e.at).toLocaleString()}`,
      detail: e.error ? `错误：${e.error.slice(0, 300)}` : `${e.rowCount ?? 0} 行`,
      entry: e,
    })),
    { placeHolder: '选择一条历史 SQL', matchOnDescription: true }
  );
  if (!pick) return;
  const action = await vscode.window.showQuickPick(
    ['重跑此 SQL', '复制 SQL', '让 AI 解释 / 优化', '清空历史'],
    { placeHolder: '操作' }
  );
  const e = pick.entry;
  if (action === '复制 SQL') {
    await vscode.env.clipboard.writeText(e.sql);
    vscode.window.showInformationMessage('已复制 SQL。');
  } else if (action === '清空历史') {
    await clearHistory();
    vscode.window.showInformationMessage('查询历史已清空。');
  } else if (action === '让 AI 解释 / 优化') {
    const context: BuiltChatContext = {
      name: 'SQL 优化上下文',
      title: 'SQL 优化上下文',
      text: [
        '# SQL 查询回顾',
        '',
        `连接：${e.connectionId}${e.database ? ' / ' + e.database : ''}`,
        `耗时：${e.durationMs}ms ${e.success ? `· ${e.rowCount ?? 0} 行` : `· 报错：${e.error}`}`,
        '',
        '```sql', e.sql, '```',
        '',
        '请按需调用 dbtool_describe_table / dbtool_query 分析表结构与执行计划，给出优化建议或修正 SQL。',
      ].join('\n'),
      refs: [{ connectionId: e.connectionId, ...(e.database ? { database: e.database } : {}) }],
      toolHint: '',
    };
    await chatBridge.attachToChat(context, { nativeTools: chatTools.nativeTools });
  } else if (action === '重跑此 SQL') {
    const doc = await vscode.workspace.openTextDocument({ language: 'sql', content: `-- @connection: ${e.connectionId}\n${e.database ? `-- @database: ${e.database}\n` : ''}${e.sql};\n` });
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand('dbtool.runSqlFile');
  }
}

export async function showSlowQueries(bridge: DatabaseBridge): Promise<void> {
  const conns = (await bridge.call<any[]>('/api/database/getConnections')) || [];
  if (!conns.length) {
    vscode.window.showWarningMessage('请先添加数据库连接。');
    return;
  }
  const pick = await vscode.window.showQuickPick(
    conns.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}`, id: String(c.id) })),
    { placeHolder: '选择要查看慢查询的连接' }
  );
  if (!pick) return;
  const threshold = await vscode.window.showInputBox({
    prompt: '慢查询阈值（毫秒）',
    value: '2000',
    validateInput: (v) => (/^\d+$/.test(v.trim()) && Number(v) > 0 ? undefined : '请输入正整数'),
  });
  if (!threshold) return;
  try {
    const rows = await bridge.call<any[]>('/api/database/getSlowQueries', {
      id: pick.id,
      minDurationMs: Number(threshold),
      limit: 50,
    });
    if (!rows || !rows.length) {
      vscode.window.showInformationMessage(`没有超过 ${threshold}ms 的慢查询记录。`);
      return;
    }
    const doc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: [
        `# 慢查询 · ${pick.label} (> ${threshold}ms)`,
        '',
        ...rows.map((r) => [
          `## ${r.durationMs}ms · ${r.success ? '成功' : '失败'} · ${new Date(r.timestamp || r.at || Date.now()).toLocaleString()}`,
          '',
          '```sql', String(r.sql || ''), '```',
          r.errorMessage ? `\n错误：${r.errorMessage}` : '',
          '',
        ].join('\n')),
      ].join('\n'),
    });
    await vscode.window.showTextDocument(doc, { preview: false });
  } catch (e: any) {
    vscode.window.showErrorMessage(`读取慢查询失败：${e?.message || String(e)}`);
  }
}
