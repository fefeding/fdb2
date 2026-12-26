/**
 * 表数据 / 结构全格式导出（宿主侧）：
 * 打通后端已有的 CSV / Excel / JSON / SQL 数据导出，以及单表 / 整库结构导出，
 * 弹原生保存对话框把结果落到用户指定位置。
 */
import * as vscode from 'vscode';
import type { DatabaseBridge } from './DatabaseBridge';

const DATA_FORMATS = [
  { label: 'CSV', value: 'CSV', ext: 'csv' },
  { label: 'Excel (.xlsx)', value: 'Excel', ext: 'xlsx' },
  { label: 'JSON', value: 'JSON', ext: 'json' },
  { label: 'SQL INSERT', value: 'SQL', ext: 'sql' },
];

export async function exportTableInteractive(bridge: DatabaseBridge): Promise<void> {
  const conns = (await bridge.call<any[]>('/api/database/getConnections')) || [];
  if (!conns.length) {
    vscode.window.showWarningMessage('请先添加数据库连接。');
    return;
  }
  const connPick = await vscode.window.showQuickPick(
    conns.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}`, id: String(c.id) })),
    { placeHolder: '选择连接' }
  );
  if (!connPick) return;
  let dbs: any[] = [];
  try { dbs = (await bridge.call<any[]>('/api/database/getDatabases', { id: connPick.id })) || []; } catch { /* ignore */ }
  const dbNames = dbs.map((d) => (typeof d === 'string' ? d : d?.name)).filter(Boolean);
  const database = dbNames.length
    ? await vscode.window.showQuickPick(dbNames, { placeHolder: '选择数据库' })
    : undefined;
  if (dbNames.length && !database) return;

  const kind = await vscode.window.showQuickPick(
    [
      { label: '表数据…', value: 'data' },
      { label: '单表结构 SQL', value: 'tableSchema' },
      { label: '整库结构 SQL', value: 'databaseSchema' },
    ],
    { placeHolder: '选择导出内容' }
  );
  if (!kind) return;

  let pathname = '';
  const body: any = { id: connPick.id, ...(database ? { database } : {}) };
  let ext = 'sql';
  let prefix = 'fdb2-export';

  if (kind.value === 'databaseSchema') {
    pathname = '/api/database/exportSchema';
    body.databaseName = database;
    prefix = `fdb2-schema-${database || 'db'}`;
  } else {
    let tables: any[] = [];
    try { tables = (await bridge.call<any[]>('/api/database/getTables', { id: connPick.id, database })) || []; } catch { /* ignore */ }
    const tableNames = tables.map((t) => String(t?.name || '')).filter(Boolean);
    if (!tableNames.length) {
      vscode.window.showWarningMessage('该库下没有可导出的表。');
      return;
    }
    const table = await vscode.window.showQuickPick(tableNames, { placeHolder: '选择表' });
    if (!table) return;
    prefix = `fdb2-${table}`;
    body.table = table;
    body.tableName = table;
    if (kind.value === 'tableSchema') {
      pathname = '/api/database/exportTableSchema';
    } else {
      const fmt = await vscode.window.showQuickPick(DATA_FORMATS, { placeHolder: '选择数据导出格式' });
      if (!fmt) return;
      pathname = `/api/database/exportTableDataTo${fmt.value}`;
      ext = fmt.ext;
      prefix = `fdb2-${table}.${fmt.ext}`;
    }
  }

  try {
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: '正在导出…', cancellable: false },
      () => bridge.call<any>(pathname, body)
    );
    const isSchemaText = kind.value === 'tableSchema' || kind.value === 'databaseSchema';
    const sourcePath = isSchemaText ? undefined : (typeof result === 'string' ? result : result?.path);
    const schemaText = isSchemaText ? (typeof result === 'string' ? result : result?.schema) : undefined;
    if (!sourcePath && typeof schemaText !== 'string') {
      vscode.window.showWarningMessage('导出完成，但未返回可保存的文件内容或路径。');
      return;
    }
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.workspace.workspaceFolders?.[0]
        ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, prefix.endsWith('.' + ext) ? prefix : `${prefix}.${ext}`)
        : undefined,
      filters: { [ext.toUpperCase()]: [ext] },
    });
    if (!target) return;
    if (typeof schemaText === 'string') {
      await vscode.workspace.fs.writeFile(target, Buffer.from(schemaText, 'utf8'));
      vscode.window.showInformationMessage(`已导出到 ${target.fsPath}`);
      return;
    }
    const isRemote = !!connPick.id.includes('::') || !!conns.find((c) => c.id === connPick.id)?._remote;
    try {
      await vscode.workspace.fs.copy(vscode.Uri.file(sourcePath!), target, { overwrite: true });
      vscode.window.showInformationMessage(`已导出到 ${target.fsPath}`);
    } catch {
      // 远程代理场景下文件生成在远端机器上，路径对本地文件系统无效
      vscode.window.showInformationMessage(
        isRemote
          ? `该文件由远程代理服务端生成：${sourcePath}（位于远端机器，无法复制到本地，请到远端路径取用）`
          : `文件已生成在本地服务端，但无法复制到本地路径：${sourcePath}`
      );
    }
  } catch (e: any) {
    vscode.window.showErrorMessage(`导出失败：${e?.message || String(e)}`);
  }
}
