/**
 * Schema Diff 与迁移预览（宿主侧）：
 * 复用后端 /api/database/compareSchemas（canonical + diffTable + emitAlterDdl/emitCreateDdl），
 * 以 Markdown 文档展示表级差异与完整迁移 SQL，并支持保存或逐条确认应用。
 */
import * as vscode from 'vscode';
import type { DatabaseBridge } from './DatabaseBridge';
import type { DbChatTools } from './DbChatTools';
import type { ChatContextBridge } from './ChatContextBridge';
import type { BuiltChatContext } from './chat-prompt';

export interface SchemaDiffResult {
  source: { id: string; database: string; kind?: string };
  target: { id: string; database: string; kind?: string };
  crossDialect?: boolean;
  addedTables: string[];
  droppedTables: string[];
  modifiedTables: Array<{ name: string; changeSet?: any; ddl: string[] }>;
  ddl: string[];
}

async function pickTarget(
  bridge: DatabaseBridge,
  conns: any[],
  title: string
): Promise<{ id: string; database: string } | undefined> {
  const connPick = await vscode.window.showQuickPick(
    conns.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}`, id: String(c.id) })),
    { placeHolder: title }
  );
  if (!connPick) return undefined;
  let dbs: any[] = [];
  try {
    dbs = (await bridge.call<any[]>('/api/database/getDatabases', { id: connPick.id })) || [];
  } catch { /* 部分连接无库概念 */ }
  const names = dbs.map((d) => (typeof d === 'string' ? d : d?.name)).filter(Boolean);
  if (!names.length) return { id: connPick.id, database: '' };
  const db = await vscode.window.showQuickPick(names, { placeHolder: `选择「${connPick.label}」的数据库` });
  return db ? { id: connPick.id, database: db } : undefined;
}

export function formatDiffMarkdown(diff: SchemaDiffResult): string {
  const lines = [
    '# fdb2 Schema Diff（迁移预览）',
    '',
    `- 基准（source）：\`${diff.source.id}\` / \`${diff.source.database || '(默认库)'}\``,
    `- 目标（target）：\`${diff.target.id}\` / \`${diff.target.database || '(默认库)'}\``,
    `- 语义：生成把**基准结构**演进到**目标结构**的 DDL`,
    ...(diff.crossDialect ? ['- ⚠️ 跨方言对比：类型映射可能不完全等价，请逐条核对 DDL'] : []),
    '',
    `## 变更汇总`,
    `- 需新建表（${diff.addedTables.length}）：${diff.addedTables.map((t) => `\`${t}\``).join('、') || '无'}`,
    `- 需删除表（${diff.droppedTables.length}）：${diff.droppedTables.map((t) => `\`${t}\``).join('、') || '无'}`,
    `- 需修改表（${diff.modifiedTables.length}）：${diff.modifiedTables.map((t) => `\`${t.name}\``).join('、') || '无'}`,
    '',
    '## 迁移 SQL',
    '',
    '```sql',
    diff.ddl.join('\n\n') || '-- 无结构差异',
    '```',
    '',
  ];
  return lines.join('\n');
}

export async function runCompareSchemas(
  bridge: DatabaseBridge,
  chatTools: DbChatTools,
  chatBridge: ChatContextBridge
): Promise<void> {
  const all = (await bridge.call<any[]>('/api/database/getConnections')) || [];
  const conns = all.filter((c) => c.type !== 'remote' && c.type !== 'mongodb' && !c._isProxy);
  if (conns.length < 1) {
    vscode.window.showWarningMessage('请至少添加一个关系型数据库连接（文档数据库不支持结构对比）。');
    return;
  }
  const source = await pickTarget(bridge, conns, '选择基准连接（source）');
  if (!source) return;
  const target = await pickTarget(bridge, conns, '选择目标连接（target，生成演进到该结构的 DDL）');
  if (!target) return;

  let diff: SchemaDiffResult;
  try {
    diff = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: '正在对比两个数据库的结构…', cancellable: false },
      () => bridge.call<SchemaDiffResult>('/api/database/compareSchemas', { source, target })
    );
  } catch (e: any) {
    vscode.window.showErrorMessage(`结构对比失败：${e?.message || String(e)}`);
    return;
  }

  const markdown = formatDiffMarkdown(diff);
  const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: markdown });
  await vscode.window.showTextDocument(doc, { preview: false });
  if (!diff.ddl.length) {
    vscode.window.showInformationMessage('两个数据库结构一致，无需迁移。');
    return;
  }

  const pick = await vscode.window.showInformationMessage(
    `结构对比完成：${diff.ddl.length} 条迁移语句。`,
    '保存为 .sql',
    '应用到目标库（逐条确认）',
    '让 AI 解读差异'
  );
  if (pick === '保存为 .sql') {
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.workspace.workspaceFolders?.[0]
        ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'fdb2-migration.sql')
        : undefined,
      filters: { SQL: ['sql'] },
    });
    if (uri) {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(diff.ddl.join('\n\n') + '\n', 'utf8'));
      vscode.window.showInformationMessage(`迁移脚本已保存到 ${uri.fsPath}`);
    }
  } else if (pick === '应用到目标库（逐条确认）') {
    let applied = 0;
    for (const sql of diff.ddl) {
      try {
        const res = await chatTools.authorizeAndRunWrite(target.id, target.database || undefined, sql);
        if (res !== undefined) applied++;
        else break; // 用户取消
      } catch (e: any) {
        vscode.window.showErrorMessage(`迁移中止：${e?.message || String(e)}`);
        break;
      }
    }
    vscode.window.showInformationMessage(`已应用 ${applied} / ${diff.ddl.length} 条迁移语句。`);
  } else if (pick === '让 AI 解读差异') {
    const context: BuiltChatContext = {
      name: 'Schema 差异',
      title: 'Schema 差异',
      text: markdown,
      refs: [
        { connectionId: source.id, ...(source.database ? { database: source.database } : {}) },
        { connectionId: target.id, ...(target.database ? { database: target.database } : {}) },
      ],
      toolHint: '',
    };
    await chatBridge.attachToChat(context, { nativeTools: chatTools.nativeTools });
  }
}
