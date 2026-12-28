import { request } from '@/service/base';
import type { ConnectionEntity, DatabaseEntity, TableEntity, ColumnEntity, IndexEntity, ForeignKeyEntity } from '@/typings/database';
import type { TableSpec } from '../../server/model/ddl-spec';

/**
 * 数据库连接管理服务
 */
export class ConnectionService {
  
  /**
   * 获取所有数据库连接配置
   */
  async getAllConnections() {
    return request('/api/database/getConnections', {});
  }

  /**
   * 根据ID获取数据库连接配置
   */
  async getConnectionById(id: string) {
    return request('/api/database/getConnection', { id });
  }

  /**
   * 添加数据库连接配置
   */
  async addConnection(connection: ConnectionEntity) {
    return request('/api/database/addConnection', connection);
  }

  /**
   * 更新数据库连接配置
   */
  async updateConnection(id: string, updates: Partial<ConnectionEntity>) {
    return request('/api/database/updateConnection', { id, ...updates });
  }

  /**
   * 删除数据库连接配置
   */
  async deleteConnection(id: string) {
    return request('/api/database/deleteConnection', { id });
  }

  /**
   * 测试数据库连接
   */
  async testConnection(connection: ConnectionEntity) {    
    return request('/api/database/testConnection', connection);
  }

  /**
   * 获取支持的数据库类型
   */
  async getDatabaseTypes() {
    return request('/api/database/getSupportedDatabaseTypes');
  }

  /**
   * 创建数据库
   */
  async createDatabase(connectionId: string, databaseName: string, options?: any) {
    return request('/api/database/createDatabase', { 
      id: connectionId, 
      databaseName, 
      options 
    });
  }

  /**
   * 删除数据库
   */
  async dropDatabase(connectionId: string, databaseName: string) {
    return request('/api/database/dropDatabase', { 
      id: connectionId, 
      databaseName 
    });
  }
}

/**
 * 数据库管理服务
 */
/**
 * 解包统一响应：{ ret, msg, data }。
 * 后端现在只返回业务数据、失败一律 throw（由响应层包装成 ret 非 0 + msg 错误信息），
 * 因此这里 ret !== 0 时直接抛出 msg，调用方拿到的就是纯净的业务数据。
 */
function unwrapData<T = any>(res: any): T {
  if (res && typeof res === 'object' && 'ret' in res && res.ret !== 0) {
    throw new Error(res.msg || '操作失败');
  }
  return (res?.data ?? res) as T;
}

export class DatabaseService {
  
  /**
   * 获取数据库列表
   */
  async getDatabases(connectionId: string) {
    return request('/api/database/getDatabases', { id: connectionId });
  }

  /**
   * 获取数据库详细信息
   */
  async getDatabaseInfo(connectionId: string, databaseName: string) {
    return request('/api/database/getDatabaseInfo', { id: connectionId, database: databaseName });
  }

  /**
   * 获取数据库表列表
   */
  async getTables(connectionId: string, databaseName: string) {
    return request('/api/database/getTables', { id: connectionId, database: databaseName });
  }

  /**
   * 获取表详细信息
   */
  async getTableInfo(connectionId: string, databaseName: string, tableName: string) {
    return request('/api/database/getTableInfo', { id: connectionId, database: databaseName, table: tableName });
  }

  /**
   * 获取表数据
   */
  async getTableData(
    connectionId: string, 
    databaseName: string, 
    tableName: string,
    page: number = 1,
    pageSize: number = 100,
    where?: string,
    orderBy?: string
  ) {
    const params = {
      id: connectionId,
      database: databaseName,
      table: tableName,
      page,
      pageSize,
      where,
      orderBy
    };
    return request('/api/database/getTableData', params);
  }

  // ---- 文档型（MongoDB）索引与聚合 ----

  /** 获取集合索引列表 */
  async getIndexes(connectionId: string, databaseName: string, tableName: string) {
    return request('/api/database/getIndexes', {
      id: connectionId, database: databaseName, table: tableName
    });
  }

  /** 创建索引：keys 形如 { name: 1 } */
  async createIndex(
    connectionId: string, databaseName: string, tableName: string,
    keys: Record<string, any>, options?: any
  ) {
    return request('/api/database/createIndex', {
      id: connectionId, database: databaseName, table: tableName, keys, options
    });
  }

  /** 删除索引 */
  async dropIndex(
    connectionId: string, databaseName: string, tableName: string, indexName: string
  ) {
    return request('/api/database/dropIndex', {
      id: connectionId, database: databaseName, table: tableName, indexName
    });
  }

  /** 执行聚合管道 */
  async aggregate(
    connectionId: string, databaseName: string, tableName: string, pipeline: any[]
  ) {
    return request('/api/database/aggregate', {
      id: connectionId, database: databaseName, table: tableName, pipeline
    });
  }

  /**
   * 执行SQL查询
   *
   * 各传输通道的错误形态不统一：Vite dev 用 HTTP 200 + {ret:非0,msg}；Web 生产用
   * HTTP 500（axios 直接 reject，真正 msg 在 error.response.data）；Electron/VSCode
   * IPC 把错误伪装成 status 500 交给 base.request 抛出。这里统一收敛成 throw Error(msg)，
   * 让 SQL 编辑器能拿到后端的真实错误（如 ORA-/MySQL 语法错误）并展示。
   */
  async executeQuery(connectionId: string, sql: string, databaseName?: string) {
    try {
      const res: any = await request('/api/database/executeQuery', { id: connectionId, sql, database: databaseName });
      // HTTP 200 但业务失败：base.request 不会抛，需在此主动识别
      if (res && typeof res === 'object' && 'ret' in res && res.ret !== 0) {
        throw new Error(res.msg || 'SQL执行失败');
      }
      return res;
    } catch (error: any) {
      // Web 生产 axios 对 HTTP 500 reject，后端 msg 在 response.data.msg 中
      const backendMsg = error?.response?.data?.msg || error?.msg;
      if (backendMsg) throw new Error(backendMsg);
      throw error;
    }
  }

  /** 本进程采集的慢查询 */
  async getSlowQueries(connectionId: string, minDurationMs = 2000, limit = 50) {
    return request('/api/database/getSlowQueries', { id: connectionId, minDurationMs, limit });
  }

  async clearSlowQueries(connectionId?: string) {
    return request('/api/database/clearSlowQueries', { id: connectionId });
  }

  /** 只读执行计划（不支持的方言返回 supported:false） */
  async explainQuery(connectionId: string, sql: string, databaseName?: string) {
    return request('/api/database/explainQuery', { id: connectionId, sql, database: databaseName });
  }

  /** 只读执行计划（不支持的方言返回 supported:false） */
  async analyzeQueryPlan(connectionId: string, sql: string, databaseName?: string) {
    return request('/api/database/analyzeQueryPlan', { id: connectionId, sql, database: databaseName });
  }

  /** 索引建议（只给候选 DDL，不自动执行） */
  async getIndexSuggestions(connectionId: string, sql: string, databaseName?: string) {
    return request('/api/database/getIndexSuggestions', { id: connectionId, sql, database: databaseName });
  }

  /** 按脱敏 SQL 聚合的慢查询归因 */
  async getSlowQueryInsights(connectionId: string, limit = 20) {
    return request('/api/database/getSlowQueryInsights', { id: connectionId, limit });
  }

  /** 只读资源指标（不支持的指标返回 supported:false） */
  async getResourceMetrics(connectionId: string, databaseName?: string) {
    return request('/api/database/getResourceMetrics', { id: connectionId, database: databaseName });
  }

  /**
   * 关闭数据库连接
   */
  async closeConnection(connectionId: string) {
    return request('/api/database/closeConnection', { id: connectionId });
  }

  /**
   * 导出表数据
   */
  async exportTableData(
    connectionId: string,
    databaseName: string,
    tableName: string,
    format: string = 'json',
    where?: string
  ) {
    return request('/api/database/exportTableData', {
      id: connectionId,
      database: databaseName,
      table: tableName,
      format,
      where
    });
  }

  /**
   * 导出表数据到SQL文件
   */
  async exportTableDataToSQL(
    connectionId: string,
    databaseName: string,
    tableName: string,
    options?: any
  ) {
    return request('/api/database/exportTableDataToSQL', {
      id: connectionId,
      database: databaseName,
      table: tableName,
      options
    });
  }

  /**
   * 导出表数据到CSV文件
   */
  async exportTableDataToCSV(
    connectionId: string,
    databaseName: string,
    tableName: string,
    options?: any
  ) {
    return request('/api/database/exportTableDataToCSV', {
      id: connectionId,
      database: databaseName,
      table: tableName,
      options
    });
  }

  /**
   * 导出表数据到JSON文件
   */
  async exportTableDataToJSON(
    connectionId: string,
    databaseName: string,
    tableName: string,
    options?: any
  ) {
    return request('/api/database/exportTableDataToJSON', {
      id: connectionId,
      database: databaseName,
      table: tableName,
      options
    });
  }

  /**
   * 导出表数据到Excel文件
   */
  async exportTableDataToExcel(
    connectionId: string,
    databaseName: string,
    tableName: string,
    options?: any
  ) {
    return request('/api/database/exportTableDataToExcel', {
      id: connectionId,
      database: databaseName,
      table: tableName,
      options
    });
  }

  /** 查询导出任务的批次进度（与 exportTableDataTo* 的 options.jobId 配套） */
  async getExportProgress(jobId: string) {
    return request('/api/database/getExportProgress', { jobId });
  }

  /**
   * 手动刷新表列表缓存（全量拉取，用于重名检测等需要最新结构的场景）
   */
  async refreshTableCache(
    connectionId: string,
    database: string
  ) {
    return unwrapData<{ count: number }>(await request('/api/database/refreshTableCache', {
      id: connectionId,
      database
    }));
  }

  /**
   * 预览建表（目标态 TableSpec -> 建表 DDL 与方言能力，不执行）
   */
  async previewCreateTable(
    connectionId: string,
    database: string,
    spec: TableSpec
  ) {
    return unwrapData<{ statements: string[]; preview: string; capabilities: any }>(await request('/api/database/previewCreateTable', {
      id: connectionId,
      database,
      spec
    }));
  }

  /**
   * 执行建表（后端检测重名后生成并执行）
   */
  async executeCreateTable(
    connectionId: string,
    database: string,
    spec: TableSpec
  ) {
    return unwrapData<{ statements: string[]; native?: boolean }>(await request('/api/database/executeCreateTable', {
      id: connectionId,
      database,
      spec
    }));
  }

  /**
   * 预览表结构变更（目标态 TableSpec -> DDL 语句与变更集，不执行）
   */
  async previewAlterTable(
    connectionId: string,
    database: string,
    tableName: string,
    spec: TableSpec
  ) {
    return unwrapData<{ statements: string[]; preview: string; capabilities: any }>(await request('/api/database/previewAlterTable', {
      id: connectionId,
      database,
      tableName,
      spec
    }));
  }

  /**
   * 执行表结构变更（后端重读实时结构生成语句并执行）
   */
  async executeAlterTable(
    connectionId: string,
    database: string,
    tableName: string,
    spec: TableSpec
  ) {
    return unwrapData<{ statements: string[]; liveColumns?: string[]; targetColumns?: string[] }>(await request('/api/database/executeAlterTable', {
      id: connectionId,
      database,
      tableName,
      spec
    }));
  }

  /**
   * 插入数据
   */
  async insertData(
    connectionId: string,
    database: string,
    tableName: string,
    data: any
  ) {
    return request('/api/database/insertData', {
      id: connectionId,
      database,
      table: tableName,
      data
    });
  }

  /**
   * 批量导入：文件已在浏览器解析为行数组，服务端按方言 bulkInsert
   */
  async importData(
    connectionId: string,
    database: string,
    tableName: string,
    rows: any[]
  ) {
    return request('/api/database/importData', {
      id: connectionId,
      database,
      table: tableName,
      rows
    });
  }

  /**
   * 更新数据
   */
  async updateData(
    connectionId: string,
    database: string,
    tableName: string,
    data: any,
    where: any,
    docId?: string
  ) {
    return request('/api/database/updateData', {
      id: connectionId,
      database,
      table: tableName,
      data,
      where,
      // 文档型（MongoDB）按 _id 定位；关系型保持 where 条件
      ...(docId !== undefined ? { docId } : {})
    });
  }

  /**
   * 删除数据
   */
  async deleteData(
    connectionId: string,
    database: string,
    tableName: string,
    where: any,
    docId?: string
  ) {
    return request('/api/database/deleteData', {
      id: connectionId,
      database,
      table: tableName,
      where,
      // 文档型（MongoDB）按 _id 定位；关系型保持 where 条件
      ...(docId !== undefined ? { docId } : {})
    });
  }

  /**
   * 截断表
   */
  async truncateTable(
    connectionId: string,
    database: string,
    tableName: string
  ) {
    return request(`/api/database/truncateTable/${connectionId}/${database}/${tableName}`);
  }

  /**
   * 删除表
   */
  async dropTable(
    connectionId: string,
    database: string,
    tableName: string
  ) {
    return request(`/api/database/dropTable/${connectionId}/${database}/${tableName}`);
  }

  /**
   * 数据库备份
   */
  async backupDatabase(
    connectionId: string,
    database: string,
    options?: any
  ) {
    const onProgress = options?.onProgress;
    return request(
      '/api/database/backup',
      { id: connectionId, databaseName: database, options },
      onProgress ? ({ onProgress } as any) : undefined
    );
  }

  /** 获取定时备份计划 */
  async getBackupSchedules() {
    return request('/api/database/getBackupSchedules', {});
  }

  /** 新增定时备份计划 */
  async addBackupSchedule(connectionId: string, database: string, intervalMinutes = 60, enabled = true) {
    return request('/api/database/addBackupSchedule', { connectionId, databaseName: database, intervalMinutes, enabled });
  }

  /** 修改定时备份计划（intervalMinutes / enabled 等） */
  async updateBackupSchedule(id: string, updates: any) {
    return request('/api/database/updateBackupSchedule', { id, ...updates });
  }

  /** 删除定时备份计划 */
  async deleteBackupSchedule(id: string) {
    return request('/api/database/deleteBackupSchedule', { id });
  }

  /** 立即执行一次备份计划 */
  async runBackupSchedule(id: string) {
    return request('/api/database/runBackupSchedule', { id });
  }

  /** 枚举服务端备份文件（用于恢复） */
  async listBackups() {
    return request('/api/database/listBackups', {});
  }

  /**
   * 导出数据库架构（DDL）
   * 后端返回：{ success: boolean, schema: string }
   */
  async exportSchema(connectionId: string, databaseName: string) {
    return request('/api/database/exportSchema', { id: connectionId, databaseName });
  }

  /**
   * 导出单张表的结构 SQL（DDL），与整库导出共用后端 emitCreateDdl
   */
  async exportTableSchema(connectionId: string, databaseName: string, tableName: string) {
    return request('/api/database/exportTableSchema', { id: connectionId, databaseName, tableName });
  }

  /**
   * 查看数据库日志
   * 后端返回：{ success: boolean, logs: any[] }
   */
  async viewLogs(connectionId: string, databaseName?: string, limit = 100) {
    return request('/api/database/viewLogs', { id: connectionId, databaseName, limit });
  }

  /**
   * 恢复数据库
   */
  async restoreDatabase(
    connectionId: string,
    database: string,
    filePath: string,
    options?: any
  ) {
    const onProgress = options?.onProgress;
    return request(
      '/api/database/restore',
      { id: connectionId, databaseName: database, filePath, options },
      onProgress ? ({ onProgress } as any) : undefined
    );
  }

  /**
   * 获取数据库统计信息
   */
  async getDatabaseStats(
    connectionId: string,
    database: string
  ) {
    return request('/api/database/getStats', { id: connectionId, databaseName: database });
  }

  /**
   * 优化数据库
   */
  async optimizeDatabase(
    connectionId: string,
    database: string
  ) {
    return request('/api/database/optimize', { id: connectionId, databaseName: database });
  }

  /**
   * 分析表
   */
  async analyzeTables(
    connectionId: string,
    database: string
  ) {
    return request('/api/database/analyze', { id: connectionId, databaseName: database });
  }

  /**
   * 修复表
   */
  async repairTables(
    connectionId: string,
    database: string
  ) {
    return request('/api/database/repair', { id: connectionId, databaseName: database });
  }

  /**
   * 检查数据库健康状态（兼容旧方法名；统一走只读健康检查路由）
   */
  async checkDatabaseHealth(
    connectionId: string,
    database: string
  ) {
    return this.checkHealth(connectionId, database);
  }

  /**
   * 只读健康检查（完整性检查 / 索引有效性 / 明确降级）
   */
  async checkHealth(
    connectionId: string,
    database: string
  ) {
    return request('/api/database/checkHealth', { id: connectionId, databaseName: database });
  }

  /**
   * 获取视图列表
   */
  async getViews(connectionId: string, databaseName: string) {
    return request('/api/database/getViews', { id: connectionId, database: databaseName });
  }

  /**
   * 获取视图定义
   */
  async getViewDefinition(connectionId: string, databaseName: string, viewName: string) {
    return request('/api/database/getViewDefinition', { id: connectionId, database: databaseName, viewName });
  }

  /**
   * 创建视图
   */
  async createView(connectionId: string, databaseName: string, viewName: string, definition: string) {
    return request('/api/database/createView', { 
      id: connectionId, 
      database: databaseName, 
      viewName, 
      definition 
    });
  }

  /**
   * 删除视图
   */
  async dropView(connectionId: string, databaseName: string, viewName: string) {
    return request('/api/database/dropView', { 
      id: connectionId, 
      database: databaseName, 
      viewName 
    });
  }

  /**
   * 获取存储过程列表
   */
  async getProcedures(connectionId: string, databaseName: string) {
    return request('/api/database/getProcedures', { id: connectionId, database: databaseName });
  }

  /**
   * 获取存储过程定义
   */
  async getProcedureDefinition(connectionId: string, databaseName: string, procedureName: string) {
    return request('/api/database/getProcedureDefinition', { 
      id: connectionId, 
      database: databaseName, 
      procedureName 
    });
  }

  /**
   * 创建存储过程
   */
  async createProcedure(connectionId: string, databaseName: string, procedureName: string, definition: string) {
    const sql = `CREATE PROCEDURE \`${procedureName}\` ${definition}`;
    return request('/api/database/executeQuery', { 
      id: connectionId, 
      sql, 
      database: databaseName 
    });
  }

  /**
   * 删除存储过程
   */
  async dropProcedure(connectionId: string, databaseName: string, procedureName: string) {
    const sql = `DROP PROCEDURE \`${procedureName}\``;
    return request('/api/database/executeQuery', { 
      id: connectionId, 
      sql, 
      database: databaseName 
    });
  }

  /**
   * 同步表结构和数据到其他数据库
   */
  async syncTable(connectionId: string, syncConfig: any) {
    return request('/api/database/syncTable', {
      id: connectionId,
      syncConfig
    });
  }

  /** 跨库结构差异预览（只计算） */
  async previewCrossDbDiff(
    source: { connectionId: string; database: string },
    target: { connectionId: string; database: string },
    options: { tables?: string[]; limit?: number } = {}
  ) {
    return request('/api/database/previewCrossDbDiff', { source, target, ...options });
  }

  /** 按勾选表名执行跨库迁移；语句由后端重新生成 */
  async executeCrossDbMigration(
    source: { connectionId: string; database: string },
    target: { connectionId: string; database: string },
    tables: string[]
  ) {
    return request('/api/database/executeCrossDbMigration', { source, target, tables });
  }
}