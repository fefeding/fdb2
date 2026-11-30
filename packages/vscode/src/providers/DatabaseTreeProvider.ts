import * as vscode from 'vscode';
import { DatabaseBridge } from '../service/DatabaseBridge';
// 与 webview 侧共用同一份视图判定（utils/table.ts），
// 避免宿主与 webview 各写一份 type 比较导致两边显示不一致
import { pickTables } from '../../../../src/platform/database/utils/table';
import { isDocumentDb } from '../../../../src/typings/database-types';
import { dbBadgeIcon } from './db-icons';

export type TreeCtx = 'connection' | 'database' | 'table' | 'column' | 'error';

/**
 * 侧边栏数据库树形视图：
 *   连接 -> 库 -> 表 -> 列
 * 所有数据通过 DatabaseBridge 复用后端 server 服务获取。
 */
export class DatabaseTreeProvider implements vscode.TreeDataProvider<DbTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<DbTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private bridge: DatabaseBridge) {}

  /** 连接 id -> 数据库类型：用于树节点按文档型/关系型显示不同图标与量词 */
  private connTypes = new Map<string, string>();

  /** 最近一次根节点加载时的连接节点，用于按连接 id 精确刷新其下 DB 列表 */
  private connectionItems = new Map<string, DbTreeItem>();

  /** 刷新整棵树，或刷新单个节点（传 element） */
  refresh(element?: DbTreeItem): void {
    this._onDidChangeTreeData.fire(element);
  }

  /** 只刷新指定连接下的子项；节点尚未加载时退化为整树刷新 */
  refreshConnection(connectionId?: string): void {
    const item = connectionId ? this.connectionItems.get(connectionId) : undefined;
    this._onDidChangeTreeData.fire(item);
  }

  getTreeItem(element: DbTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: DbTreeItem): Promise<DbTreeItem[]> {
    try {
      if (!element) {
        // 空列表返回 []，由 package.json 的 viewsWelcome 负责展示引导
        const conns = (await this.bridge.call<any[]>('/api/database/getConnections')) || [];
        this.connTypes.clear();
        this.connectionItems.clear();
        return conns.map((c) => {
          this.connTypes.set(c.id, String(c.type || ''));
          const item = DbTreeItem.connection(c);
          this.connectionItems.set(c.id, item);
          return item;
        });
      }

      if (element.ctx === 'connection') {
        const dbs = (await this.bridge.call<string[]>('/api/database/getDatabases', { id: element.connectionId })) || [];
        return dbs.map((d) => DbTreeItem.database(d, element.connectionId!));
      }

      if (element.ctx === 'database') {
        const tables = (await this.bridge.call<any[]>('/api/database/getTables', {
          id: element.connectionId,
          database: element.database
        })) || [];
        // 与桌面端工作台一致：视图不进左侧树，统一在数据库详情页的「视图」标签页展示
        const type = this.connTypes.get(element.connectionId!) || '';
        return pickTables(tables).map((t) =>
          DbTreeItem.table(t.name, t.rowCount, t.comment, element.connectionId!, element.database!, type)
        );
      }

      if (element.ctx === 'table') {
        const info = await this.bridge.call<any>('/api/database/getTableInfo', {
          id: element.connectionId,
          database: element.database,
          table: element.table
        });
        const cols = (info && info.columns) || [];
        return cols.map((c: any) => DbTreeItem.column(c, element.connectionId!, element.database!, element.table!));
      }

      return [];
    } catch (e: any) {
      return [DbTreeItem.error(e?.message || String(e))];
    }
  }
}

export class DbTreeItem extends vscode.TreeItem {
  /** 原始连接配置（仅连接节点有值），右键命令需要完整的 type/host/port… 才能测试连接 */
  public connection?: any;

  constructor(
    public readonly label: string,
    public readonly ctx: TreeCtx,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public connectionId?: string,
    public database?: string,
    public table?: string
  ) {
    super(label, collapsibleState);
    this.contextValue = ctx;
  }

  static connection(c: any): DbTreeItem {
    const item = new DbTreeItem(
      c.name,
      'connection',
      vscode.TreeItemCollapsibleState.Collapsed,
      c.id
    );
    item.connection = c;
    item.id = c.id; // 供 TreeView 稳定复用展开状态
    item.iconPath = dbBadgeIcon(c.type);
    const typeLabel = (c.type || '').toUpperCase();
    item.description = `${typeLabel} · ${c.host || ''}${c.port ? ':' + c.port : ''}${c.database ? '/' + c.database : ''}`;
    item.command = {
      command: 'dbtool.openExplorer',
      title: '打开数据库工作台',
      arguments: [{ connectionId: c.id }]
    };
    item.tooltip = `${c.name}\n${typeLabel} @ ${c.host || ''}:${c.port || ''}`;
    return item;
  }

  static database(name: string, connId: string): DbTreeItem {
    const item = new DbTreeItem(name, 'database', vscode.TreeItemCollapsibleState.Collapsed, connId, name);
    item.iconPath = new vscode.ThemeIcon('database');
    item.command = {
      command: 'dbtool.openExplorer',
      title: '打开数据库工作台',
      arguments: [{ connectionId: connId, database: name }]
    };
    return item;
  }

  static table(
    name: string,
    rowCount: number | undefined,
    comment: string | undefined,
    connId: string,
    db: string,
    type?: string
  ): DbTreeItem {
    const item = new DbTreeItem(name, 'table', vscode.TreeItemCollapsibleState.Collapsed, connId, db, name);
    // 文档型（MongoDB）：节点是集合，量词用"个文档"
    const doc = isDocumentDb(type);
    item.iconPath = new vscode.ThemeIcon(doc ? 'symbol-array' : 'table');
    const desc: string[] = [];
    if (rowCount !== undefined && rowCount !== null) desc.push(doc ? `${rowCount} 个文档` : `${rowCount} 行`);
    if (comment) desc.push(comment);
    item.description = desc.join(' · ');
    item.command = {
      command: 'dbtool.openExplorer',
      title: '打开数据库工作台',
      arguments: [{ connectionId: connId, database: db, table: name }]
    };
    return item;
  }

  static column(c: any, connId: string, db: string, table: string): DbTreeItem {
    const item = new DbTreeItem(c.name, 'column', vscode.TreeItemCollapsibleState.None, connId, db, table);
    item.iconPath = new vscode.ThemeIcon('symbol-field');
    const parts: string[] = [];
    if (c.type) parts.push(c.type);
    if (c.isPrimary) parts.push('PK');
    if (c.nullable === false || c.notNull) parts.push('NOT NULL');
    if (c.isAutoIncrement) parts.push('AUTO_INCREMENT');
    item.description = parts.join(' · ');
    return item;
  }

  static error(msg: string): DbTreeItem {
    const item = new DbTreeItem('错误: ' + msg, 'error', vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon('error');
    return item;
  }
}
