// 必须最先导入：在任何 server 模块被加载前设置 DB_TOOL_DATA_DIR。
import './prelude';

import * as vscode from 'vscode';
import { DatabaseBridge } from './service/DatabaseBridge';
import { DatabaseTreeProvider, DbTreeItem } from './providers/DatabaseTreeProvider';
import { WebViewProvider } from './providers/WebViewProvider';
import { isDocumentDb } from '../../../src/typings/database-types';
import { pickTables } from '../../../src/platform/database/utils/table';
import { buildChatPrompt } from './service/chat-prompt';
import { ChatContextBridge } from './service/ChatContextBridge';
import { DbChatTools } from './service/DbChatTools';
import { dedupeRefs, type DbChatRef } from './service/chat-tools-core';
import { SqlFileRunner } from './service/SqlFileRunner';
import { runCompareSchemas } from './service/SchemaDiff';
import { exportLastResult, insertResultIntoEditor } from './service/ResultDelivery';
import { SshTunnelManager } from './service/SshTunnel';
import { recordHistory, showQueryHistory, showSlowQueries } from './service/QueryHistory';
import { exportTableInteractive } from './service/TableExporter';

let bridge: DatabaseBridge;
let treeProvider: DatabaseTreeProvider;
let webViewProvider: WebViewProvider;
let chatBridge: ChatContextBridge;
let chatTools: DbChatTools;

// 兜底：避免单个未捕获异常 / 未处理的 Promise 拒绝直接终止扩展宿主进程
// （否则会导致调试宿主窗口关闭、所有 webview 面板丢失）。
// 静默吞掉会让排查完全无从下手，至少写入扩展宿主控制台。
process.on('uncaughtException', (err) => console.error('[fdb2] uncaughtException:', err));
process.on('unhandledRejection', (reason) => console.error('[fdb2] unhandledRejection:', reason));

/**
 * 右键菜单 / 命令行传入的参数可能是：
 *  - DbTreeItem（view/item/context 一律传 TreeItem 本身）
 *  - 原始连接对象（从 webview 或其它命令调用）
 *  - undefined
 * 统一解析为连接配置对象。
 */
async function resolveConnection(arg?: any): Promise<any | undefined> {
  if (!arg) {
    // 未在树上选择时，弹出快速选择
    const conns = (await bridge.call<any[]>('/api/database/getConnections')) || [];
    if (conns.length === 0) return undefined;
    if (conns.length === 1) return conns[0];
    const pick = await vscode.window.showQuickPick(
      conns.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}`, conn: c })),
      { placeHolder: '选择数据库连接' }
    );
    return pick?.conn;
  }
  if (arg.connection) return arg.connection;
  if (arg.id || arg.connectionId) {
    const id = arg.id || arg.connectionId;
    const conns = (await bridge.call<any[]>('/api/database/getConnections')) || [];
    return conns.find((c) => c.id === id) || { id, name: arg.label || id };
  }
  return undefined;
}

/** 树节点 -> 导航 query（与桌面端路由 query 一致） */
function queryOf(item: any): Record<string, string> {
  const q: Record<string, string> = {};
  if (!item) return q;
  if (item.connectionId) q.connectionId = item.connectionId;
  if (item.database) q.database = item.database;
  if (item.table) q.table = item.table;
  return q;
}

const RATE_URL =
  'https://marketplace.visualstudio.com/items?itemName=fefeding.vscode-fdb2&ssr=false#review-details';

function openRatingPage(): void {
  void vscode.env.openExternal(vscode.Uri.parse(RATE_URL));
}

/** 按连接方言引用标识符：MySQL/ClickHouse 用反引号，MSSQL 用方括号，其余用双引号。 */
function quoteIdentifier(type: string, identifier: string): string {
  const t = String(type || '').toLowerCase();
  if (t === 'mysql' || t === 'mariadb' || t === 'clickhouse') return `\`${identifier}\``;
  if (t === 'mssql' || t === 'sqlserver') return `[${identifier}]`;
  return `"${identifier}"`;
}

/** 复制表名右键命令：关系型生成 SELECT，文档型生成等价的 mongo shell 查询。 */
function buildSelectSQL(type: string, database?: string, table?: string): string {
  if (isDocumentDb(type)) {
    return `db.getCollection(${JSON.stringify(table || '')}).find().limit(100);`;
  }
  const db = database ? `${quoteIdentifier(type, database)}.` : '';
  return `SELECT * FROM ${db}${quoteIdentifier(type, table || '')} LIMIT 100;`;
}

/** 树节点 / webview / 命令面板传入的引用参数统一解析为 DbChatRef[] */
function toChatRefs(args: any[]): DbChatRef[] {
  const refs: DbChatRef[] = [];
  for (const arg of args) {
    if (!arg || typeof arg !== 'object') continue;
    const connectionId = arg.connectionId || (arg.ctx ? undefined : arg.id);
    if (!connectionId || typeof connectionId !== 'string') continue;
    // 连接节点（ctx=connection 或没有 database/table）表示整个连接
    if (arg.ctx === 'connection' || (!arg.database && !arg.table)) {
      refs.push({ connectionId });
    } else if (arg.database) {
      refs.push({ connectionId, database: arg.database, ...(arg.table ? { table: arg.table } : {}) });
    }
  }
  return dedupeRefs(refs);
}

/** 注入轻量引用与按需提示词并注册/提供只读分析工具（不预先查询表结构或数据）。 */
async function addRefsToChat(refs: DbChatRef[], extensionPath: string): Promise<void> {
  if (dedupeRefs(refs).length === 0) {
    vscode.window.showWarningMessage('请先在数据库树中选择连接、库或表。');
    return;
  }
  const built = buildChatPrompt(refs);
  try {
    const result = await chatTools.attach(built.refs, extensionPath);
    await chatBridge.attachToChat(built, {
      nativeTools: result.nativeTools,
      mcpHint: result.mcpHint
    });
    vscode.window.showInformationMessage(`已将 ${built.refs.length} 个数据库引用添加到 AI 对话。`);
  } catch (e: any) {
    vscode.window.showErrorMessage(`添加到 AI 对话失败：${e?.message || String(e)}`);
  }
}

/** 命令面板 / 无树选中时的交互式选择：连接 → 整个连接 / 库 / 多选表 */
async function pickChatRefs(): Promise<DbChatRef[]> {
  const conns = (await bridge.call<any[]>('/api/database/getConnections')) || [];
  if (conns.length === 0) {
    vscode.window.showWarningMessage('请先添加数据库连接。');
    return [];
  }
  const connPick = await vscode.window.showQuickPick(
    conns.map((c) => ({
      label: c.name,
      description: `${(c.type || '').toUpperCase()} ${c.host || ''}${c.port ? ':' + c.port : ''}`,
      conn: c
    })),
    { placeHolder: '选择要添加到 AI 对话的数据库连接' }
  );
  if (!connPick) return [];
  const connectionId = String(connPick.conn.id);

  const scopePick = await vscode.window.showQuickPick(
    [
      { label: '整个连接（所有库）', value: 'connection' },
      { label: '选择数据库', value: 'database' },
      { label: '选择多个表', value: 'tables' },
    ],
    { placeHolder: '选择添加到 AI 对话的范围' }
  );
  if (!scopePick) return [];
  if (scopePick.value === 'connection') return [{ connectionId }];

  const dbs = (await bridge.call<any[]>('/api/database/getDatabases', { id: connectionId })) || [];
  const dbNames = dbs.map((d) => (typeof d === 'string' ? d : d?.name)).filter(Boolean);
  if (dbNames.length === 0) {
    vscode.window.showWarningMessage('该连接下没有可用的数据库。');
    return [];
  }
  const dbPick = await vscode.window.showQuickPick(dbNames, { placeHolder: '选择数据库' });
  if (!dbPick) return [];
  if (scopePick.value === 'database') return [{ connectionId, database: dbPick }];

  const tables = (await bridge.call<any[]>('/api/database/getTables', { id: connectionId, database: dbPick })) || [];
  const picked = pickTables(tables);
  if (picked.length === 0) {
    vscode.window.showWarningMessage('该库下没有可用的表。');
    return [];
  }
  const tablePicks = await vscode.window.showQuickPick(
    picked.map((t) => ({ label: t.name, description: [t.rowCount !== undefined ? `${t.rowCount} 行` : '', t.comment || ''].filter(Boolean).join(' · ') })),
    { canPickMany: true, placeHolder: '选择要添加到 AI 对话的表（可多选）' }
  );
  if (!tablePicks || tablePicks.length === 0) return [];
  return tablePicks.map((t) => ({ connectionId, database: dbPick, table: t.label }));
}

export function activate(context: vscode.ExtensionContext): void {
  bridge = new DatabaseBridge();
  treeProvider = new DatabaseTreeProvider(bridge);
  webViewProvider = new WebViewProvider(context, bridge, treeProvider);
  chatBridge = new ChatContextBridge();
  chatTools = new DbChatTools(bridge);

  const chatOutput = vscode.window.createOutputChannel('fdb2 AI Chat');
  context.subscriptions.push(chatOutput);
  chatBridge.log = (line) => chatOutput.appendLine(line);
  chatTools.log = (line) => chatOutput.appendLine(line);
  webViewProvider.onAddToChat = (refs) => void addRefsToChat(refs, context.extensionPath);
  const sqlRunner = new SqlFileRunner(bridge, chatTools, chatBridge, (r) =>
    void recordHistory({
      at: r.at,
      connectionId: r.connectionId,
      database: r.database,
      sql: r.sql,
      durationMs: r.durationMs,
      success: !r.error,
      error: r.error,
      rowCount: r.rows.length,
      source: 'sqlFile',
    })
  );
  const sshTunnels = new SshTunnelManager(bridge);
  context.subscriptions.push(
    chatBridge,
    chatTools,
    sqlRunner,
    sshTunnels,
    vscode.languages.registerCodeLensProvider({ language: 'sql' }, sqlRunner.codeLensProvider)
  );

  const treeView = vscode.window.createTreeView('databaseExplorer', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
    canSelectMany: true
  });
  context.subscriptions.push(treeView);

  const register = (id: string, handler: (...args: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));

  // 树节点点击命令：打开完整工作台并导航到对应位置（与桌面端一致）
  register('dbtool.openExplorer', (query: Record<string, string> = {}) => {
    webViewProvider.showExplorerPanel(query);
  });

  register('dbtool.addConnection', () => webViewProvider.showConnectionPanel());
  register('dbtool.openCommandPalette', () => webViewProvider.openCommandPalette());
  register('dbtool.rate', () => openRatingPage());

  register('dbtool.editConnection', async (item?: any) => {
    const conn = await resolveConnection(item);
    if (!conn) {
      vscode.window.showWarningMessage('请在连接节点上右键选择「编辑连接」。');
      return;
    }
    webViewProvider.showConnectionPanel(conn);
  });

  register('dbtool.refreshConnections', (item?: any) => {
    bridge.invalidate();
    // 只有连接节点适合作为局部刷新目标；错误节点/其它节点必须整树刷新，
    // 否则会只刷新那个错误占位项，看起来「报错后刷新没反应」。
    if (item instanceof DbTreeItem && item.ctx === 'connection') treeProvider.refresh(item);
    else treeProvider.refresh();
  });

  register('dbtool.refreshConnection', async (item?: any) => {
    const conn = await resolveConnection(item);
    if (conn?.id) treeProvider.refreshConnection(conn.id);
    else treeProvider.refresh();
  });

  // 「数据库浏览器」与「新建查询」在树上作用于选中连接，未选中则弹快速选择
  register('dbtool.openDatabasePanel', (item?: any) => {
    const q = queryOf(item);
    if (!q.connectionId) {
      const id = item?.connection?.id || item?.id || item?.connectionId;
      if (id) q.connectionId = id;
    }
    webViewProvider.showExplorerPanel(q);
  });

  // 备份/恢复：直接打开目标连接与库的「工具」标签（恢复从服务端备份列表选择，webview 内文件选择不可用）
  const openBackupTools = async (item?: any) => {
    const q = queryOf(item);
    if (!q.connectionId) {
      const conn = await resolveConnection(item);
      if (!conn?.id) {
        vscode.window.showWarningMessage('请选择连接后再执行备份/恢复。');
        return;
      }
      q.connectionId = conn.id;
    }
    if (!q.database) {
      const fromItem = item?.connection?.database || item?.database;
      if (fromItem) {
        q.database = fromItem;
      } else {
        try {
          const response: any = await bridge.call('/api/database/getDatabases', { id: q.connectionId });
          const list = response?.data?.databases ?? response?.databases ?? (Array.isArray(response) ? response : []);
          const names = list.map((db: any) => typeof db === 'string' ? db : db?.name).filter(Boolean);
          const picked = await vscode.window.showQuickPick(names, { placeHolder: '选择数据库' });
          if (!picked) return;
          q.database = picked;
        } catch (error: any) {
          vscode.window.showErrorMessage(`加载数据库列表失败: ${error?.message || String(error)}`);
          return;
        }
      }
    }
    q.tool = 'backup';
    webViewProvider.showExplorerPanel(q);
  };
  register('dbtool.backupDatabase', openBackupTools);
  register('dbtool.restoreDatabase', openBackupTools);

  register('dbtool.openQueryPanel', async (item?: any) => {
    if (typeof item === 'string') {
      webViewProvider.showQueryPanel(item);
      return;
    }
    const conn = await resolveConnection(item);
    webViewProvider.showQueryPanel(conn?.id);
  });

  register('dbtool.testConnection', async (item?: any) => {
    let conn: any;
    try {
      conn = await resolveConnection(item);
      if (!conn) {
        vscode.window.showWarningMessage('请在连接节点上右键选择「测试连接」。');
        return;
      }
      const ok = await bridge.call<boolean>('/api/database/testConnection', conn);
      if (ok) {
        vscode.window.showInformationMessage(`连接「${conn.name}」测试成功。`);
      } else {
        vscode.window.showErrorMessage(`连接「${conn.name}」测试失败。`);
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(`测试连接失败: ${e?.message || String(e)}`);
    }
  });

  register('dbtool.deleteConnection', async (item?: any) => {
    const conn = await resolveConnection(item);
    if (!conn) return;
    const pick = await vscode.window.showWarningMessage(
      `确定删除连接「${conn.name}」吗？`,
      { modal: true },
      '删除'
    );
    if (pick !== '删除') return;
    try {
      await bridge.call('/api/database/deleteConnection', { id: conn.id });
      treeProvider.refresh();
      vscode.window.showInformationMessage(`已删除连接「${conn.name}」。`);
    } catch (e: any) {
      vscode.window.showErrorMessage(`删除失败: ${e?.message || String(e)}`);
    }
  });

  // 表节点：右键传进来的是 DbTreeItem
  register('dbtool.viewTableData', (item?: any) => {
    if (!item?.connectionId || !item?.database || !item?.table) {
      vscode.window.showWarningMessage('请在表节点上右键选择「查看数据」。');
      return;
    }
    // 走完整工作台，复用桌面端升级后的可编辑网格（单元格选区/Excel 粘贴/批量提交）
    webViewProvider.showExplorerPanel({
      connectionId: item.connectionId,
      database: item.database,
      table: item.table
    });
  });

  register('dbtool.viewTableStructure', (item?: any) => {
    if (!item?.connectionId || !item?.database || !item?.table) {
      vscode.window.showWarningMessage('请在表节点上右键选择「查看结构」。');
      return;
    }
    webViewProvider.showTableStructurePanel(item.connectionId, item.database, item.table);
  });

  register('dbtool.copyTableName', async (item?: any) => {
    if (!item?.table) return;
    await vscode.env.clipboard.writeText(item.table);
    vscode.window.showInformationMessage(`已复制表名: ${item.table}`);
  });

  register('dbtool.copySelectSQL', async (item?: any) => {
    if (!item?.table) return;
    const conn = await resolveConnection(item);
    const sql = buildSelectSQL(String(conn?.type || ''), item.database, item.table);
    await vscode.env.clipboard.writeText(sql);
    vscode.window.showInformationMessage('已复制 SELECT 语句。');
  });

  // 「添加到 AI 对话」：树右键/单选/多选传入 DbTreeItem[]，命令面板无参则走交互式选择
  register('dbtool.addToChat', async (arg?: any, ...rest: any[]) => {
    const args = Array.isArray(arg) ? arg : arg ? [arg] : [];
    // 多选上下文菜单的第一个参数为选中项数组，第二个参数为被点击项
    let refs = toChatRefs(args);
    if (refs.length === 0 && rest[0]) refs = toChatRefs([rest[0]]);
    if (refs.length === 0 && args.length === 0) refs = await pickChatRefs();
    await addRefsToChat(refs, context.extensionPath);
  });

  register('dbtool.clearChatContext', async () => {
    await chatTools.clear();
    vscode.window.showInformationMessage('已清除 AI 对话中的数据库引用。');
  });

  register('dbtool.copyMcpConfig', () => chatTools.copyConfig(context.extensionPath));

  // ---- P1/P2：.sql 原生执行、Schema 对比、结果交付、SSH 隧道、查询历史、全格式导出 ----
  register('dbtool.runSqlFile', (arg?: any) => sqlRunner.run(arg || {}));
  register('dbtool.bindSqlFile', () => sqlRunner.bindCurrentFile());
  register('dbtool.explainSqlError', () => sqlRunner.explainLastError());
  register('dbtool.compareSchemas', () => runCompareSchemas(bridge, chatTools, chatBridge));
  register('dbtool.exportLastResult', () => exportLastResult(sqlRunner));
  register('dbtool.insertLastResult', () => insertResultIntoEditor(sqlRunner));
  register('dbtool.startSshTunnel', () => sshTunnels.startInteractive());
  register('dbtool.manageSshTunnels', () => sshTunnels.manage());
  register('dbtool.showQueryHistory', () => showQueryHistory(bridge, chatBridge, chatTools));
  register('dbtool.showSlowQueries', () => showSlowQueries(bridge));
  register('dbtool.exportTable', () => exportTableInteractive(bridge));
  register('dbtool.openExplorerBeside', (item?: any) => {
    const q = queryOf(item);
    if (!q.connectionId) {
      const id = item?.connection?.id || item?.id || item?.connectionId;
      if (id) q.connectionId = id;
    }
    webViewProvider.showExplorerPanel(q, true);
  });

  // 首次激活时刷新树（加载已保存的连接）
  treeProvider.refresh();
}

export async function deactivate(): Promise<void> {
  // 关闭所有活跃数据库连接，避免资源泄漏
  try {
    const conns = (await bridge?.call<any[]>('/api/database/getConnections')) || [];
    await Promise.all(
      conns.map((c) => bridge.call('/api/database/closeConnection', { id: c.id }).catch(() => undefined))
    );
  } catch {
    /* ignore */
  }
  try {
    webViewProvider?.dispose();
  } catch {
    /* ignore */
  }
}
