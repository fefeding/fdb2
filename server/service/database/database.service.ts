import { ConnectionService } from '../connection.service';
import { BaseDatabaseService } from './base.service';
import type { DataSource } from 'typeorm';
import {
  DatabaseEntity,
  TableEntity
} from '../../model/database.entity';
import { getDialectInfo, getHealthCheckMode, quoteIdentifier, type DialectKind } from '../../core/dialect';
import { classifySql } from '../../core/query-builder';
import { isSafeReadOnlySql } from '../../core/sql-safety';
import { normalizePlan } from '../../core/query-plan';
import { collectRelations, suggestIndexes } from '../../core/index-advisor';
import {
  aggregateSlowQueries,
  clearSlowQueries,
  listSlowQueries,
  redactSqlForMetrics,
  recordQuery,
  type QuerySource
} from '../../core/query-metrics';
import { canonicalizeTableEntity, canonicalizeTableSpec } from '../../core/schema/canonical';
import { diffTable } from '../../core/schema/diff';
import { ddlCapabilities, emitAlterDdl, emitCreateDdl, tableNameEquals } from '../../core/schema/ddl-emitter';
import { convertRowsForTarget, safeBatchSize } from '../../core/schema/sync-value-mapper';
import type { DdlCapability, DdlExecuteResult, DdlPreview, TableSpec } from '../../model/ddl-spec';
import {
  compareCrossDbTable,
  matchCrossDbTables,
  summarizeCrossDbDiff,
  type CrossDbTableInput
} from '../../core/schema/cross-db-diff';
import { MySQLService } from './mysql.service';
import { PostgreSQLService } from './postgres.service';
import { SQLiteService } from './sqlite.service';
import { OracleService } from './oracle.service';
import { SQLServerService } from './mssql.service';
import { CockroachDBService } from './cockroachdb.service';
import { MongoDBService } from './mongodb.service';
import { SAPHANADatabaseService } from './sap.service';
import { ClickHouseService } from './clickhouse.service';

const IMPORT_TEXT_TYPE_RE = /\b(?:character|varchar|nvarchar|char|nchar|text|ntext|clob|longtext|mediumtext|tinytext)\b/i;
const IMPORT_NUMERIC_TYPE_RE = /\b(?:integer|int|bigint|smallint|tinyint|mediumint|decimal|numeric|dec|fixed|float|double|real|money|number)\b/i;
const IMPORT_BOOL_TYPE_RE = /\b(?:bool|boolean)\b/i;
const IMPORT_NUMERIC_STRING_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function importSignificantDigits(raw: string): number {
  return raw.replace(/^[+-]/, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length;
}

function coerceImportValue(value: any, columnType: string): any {
  if (value === null || value === undefined) return null;
  const type = String(columnType || '').toLowerCase();
  const isText = IMPORT_TEXT_TYPE_RE.test(type);

  // 空串只对非文本列表示缺失；文本列必须保留用户显式输入的 ''。
  if (value === '') return isText ? '' : null;
  if (isText) return value;

  if (IMPORT_BOOL_TYPE_RE.test(type)) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0) return false;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') return true;
      if (normalized === 'false' || normalized === '0') return false;
    }
    return value;
  }

  if (IMPORT_NUMERIC_TYPE_RE.test(type) && typeof value === 'string') {
    const raw = value.trim();
    if (!IMPORT_NUMERIC_STRING_RE.test(raw)) return value;
    const number = Number(raw);
    if (Number.isNaN(number)) return value;
    // 大整数超出安全范围、高精度小数有效位超过 15 位时保留原字符串，避免 Number() 静默丢精度。
    if (Number.isInteger(number) ? !Number.isSafeInteger(number) : importSignificantDigits(raw) > 15) {
      return value;
    }
    return number;
  }

  if (typeof value === 'string') {
    if (value === 'true') return true;
    if (value === 'false') return false;
  }
  return value;
}

/** 纯函数：把导入行按 getColumns 的列全集归一化，供测试与 importData 共用。 */
export function normalizeImportRows(rows: any[], columns: any[]): any[] {
  if (!Array.isArray(rows)) return [];
  const definitions = (Array.isArray(columns) ? columns : [])
    .map((column: any) => ({
      name: String(column?.name ?? '').trim(),
      type: String(column?.type ?? ''),
      isAutoIncrement: !!column?.isAutoIncrement
    }))
    // 自增/identity 列不能显式写值，否则 PG/CRDB/MSSQL/Oracle 会直接拒绝整批导入。
    .filter((column) => column.name && !column.isAutoIncrement);
  const names = definitions.map((column) => column.name);
  const types = new Map(definitions.map((column) => [column.name, column.type]));

  const normalized: any[] = [];
  for (const row of rows) {
    const out: Record<string, any> = {};
    for (const name of names) out[name] = null;
    if (!row || typeof row !== 'object') {
      normalized.push(out);
      continue;
    }

    for (const key of Object.keys(row)) {
      const name = key.trim();
      if (!types.has(name)) continue;
      out[name] = coerceImportValue((row as any)[key], types.get(name) || '');
    }
    normalized.push(out);
  }
  return normalized;
}

/** 同步到关系库时，把文档库里的 BSON/嵌套值转成驱动可绑定的标量。 */
export function normalizeSyncRowForRelational(row: any): Record<string, any> {
  const out: Record<string, any> = {};
  if (!row || typeof row !== 'object' || Array.isArray(row)) return out;
  for (const [key, value] of Object.entries(row)) {
    if (value === null || value === undefined) {
      out[key] = null;
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      out[key] = value;
    } else if (Buffer.isBuffer(value) || value instanceof Date) {
      out[key] = value;
    } else if (typeof (value as any).toHexString === 'function' || (value as any)._bsontype === 'ObjectId') {
      out[key] = String(value);
    } else if (typeof value === 'object') {
      out[key] = JSON.stringify(value);
    } else {
      out[key] = String(value);
    }
  }
  return out;
}

/** 同一批次按字段并集补齐，避免 bulkInsert 只取首行字段导致后续文档字段丢失。 */
export function normalizeSyncRowsForRelational(rows: any[]): Record<string, any>[] {
  const normalized = (Array.isArray(rows) ? rows : []).map(normalizeSyncRowForRelational);
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of normalized) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return normalized.map((row) => {
    const out: Record<string, any> = {};
    for (const key of keys) out[key] = Object.prototype.hasOwnProperty.call(row, key) ? row[key] : null;
    return out;
  });
}

/**
 * 数据库服务管理类
 * 负责根据数据库类型选择相应的服务实现
 */
export class DatabaseService {

  public connectionService: ConnectionService;
  private mysqlService: MySQLService;
  private postgreSQLService: PostgreSQLService;
  private sqliteService: SQLiteService;
  private oracleService: OracleService;
  private sqlServerService: SQLServerService;
  private cockroachDBService: CockroachDBService;
  private mongoDBService: MongoDBService;
  private sapHANADatabaseService: SAPHANADatabaseService;
  private clickHouseService: ClickHouseService;

  constructor() {
    this.connectionService = new ConnectionService();
    
      this.mysqlService = new MySQLService();
      this.postgreSQLService = new PostgreSQLService();
      this.sqliteService = new SQLiteService();
      this.oracleService = new OracleService();
      this.sqlServerService = new SQLServerService();
      this.cockroachDBService = new CockroachDBService();
      this.mongoDBService = new MongoDBService();
      this.sapHANADatabaseService = new SAPHANADatabaseService();
      this.clickHouseService = new ClickHouseService();
  }

  /**
   * 获取数据库服务实例
   */
  public getDatabaseService(type: string): BaseDatabaseService {    
    
    switch (type.toLowerCase()) {
      case 'mysql':
      case 'aurora-mysql':
      case 'auroramysql':
        return this.mysqlService;
      case 'postgres':
      case 'postgresql':
      case 'aurora-postgres':
      case 'aurorapostgres':
      case 'aurora-postgresql':
        return this.postgreSQLService;
      case 'sqlite':
      case 'better-sqlite3':
      case 'bettersqlite3':
        return this.sqliteService;
      case 'oracle':
        return this.oracleService;
      case 'mssql':
      case 'sqlserver':
        return this.sqlServerService;
      case 'cockroachdb':
      case 'cockroach':
        return this.cockroachDBService;
      case 'mongodb':
      case 'mongo':
        return this.mongoDBService;
      case 'sap':
      case 'sap-hana':
      case 'saphana':
        return this.sapHANADatabaseService;
      case 'clickhouse':
      case 'click-house':
        return this.clickHouseService;
      default:
        throw new Error(`不支持的数据库类型: ${type}`);
    }
  }

  /**
   * 获取数据库列表
   */
  async getDatabases(connectionId: string): Promise<string[]> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getDatabases(dataSource);
  }

  /**
   * 获取数据库详细信息
   */
  async getDatabaseInfo(connectionId: string, databaseName: string): Promise<DatabaseEntity> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getDatabaseInfo(dataSource, databaseName);
  }

  /**
   * 获取数据库表列表
   */
  async getTables(connectionId: string, databaseName: string): Promise<TableEntity[]> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getTables(dataSource, databaseName);
  }

  /**
   * 获取表详细信息
   */
  async getTableInfo(connectionId: string, databaseName: string, tableName: string): Promise<TableEntity> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getTableInfo(dataSource, databaseName, tableName);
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
  ): Promise<{ data: any[], total: number }> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getTableData(dataSource, databaseName, tableName, page, pageSize, where, orderBy);
  }

  /**
   * 执行SQL查询。source='editor' 的查询会进入进程内慢查询采样，不写磁盘。
   */
  async executeQuery(
    connectionId: string,
    sql: string,
    databaseName?: string,
    source: QuerySource = 'internal'
  ): Promise<any> {
    const startedAt = Date.now();
    let dialect = 'unknown';
    let rowCount: number | null = null;
    let success = false;
    let errorMessage: string | undefined;

    try {
      const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
      dialect = String(dataSource.options.type || '');
      const databaseService = this.getDatabaseService(dialect);
      const result = await databaseService.executeQuery(dataSource, sql);
      rowCount = Array.isArray(result) ? result.length : null;
      success = true;
      return result;
    } catch (error: any) {
      errorMessage = error?.message ? String(error.message).split('\n')[0] : String(error);
      throw error;
    } finally {
      // 所有经 executeQuery 的语句都参与采样：编辑器查询与表数据 CRUD/DDL 都可能成为慢查询。
      const kind = classifySql(sql).kind;
      recordQuery({
        connectionId,
        database: databaseName,
        dialect,
        sql,
        type: kind === 'select' || kind === 'write' || kind === 'ddl' ? kind : 'other',
        durationMs: Date.now() - startedAt,
        success,
        rowCount,
        errorMessage,
        source
      });
    }
  }

  // ---- 表列表缓存 ----
  // 预览在用户每次输入后（防抖）都会触发，全量 getTables 对大库是重操作；
  // 但执行前必须拿到最新列表，否则重名检测会失效 → 预览走缓存、执行强制刷新。
  private tableListCache = new Map<string, { tables: any[]; ts: number }>();
  private static readonly TABLE_LIST_TTL_MS = 30_000;

  private tableListKey(connectionId: string, databaseName: string): string {
    return `${connectionId}::${databaseName}`;
  }

  /** 取表列表（force = 跳过缓存全量拉取） */
  private async getTableList(
    connectionId: string,
    databaseName: string,
    force: boolean
  ): Promise<any[]> {
    const key = this.tableListKey(connectionId, databaseName);
    const hit = this.tableListCache.get(key);
    if (!force && hit && Date.now() - hit.ts < DatabaseService.TABLE_LIST_TTL_MS) {
      return hit.tables;
    }
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const dbService = this.getDatabaseService(dataSource.options.type as string);
    const tables = await dbService.getTables(dataSource, databaseName);
    const list = Array.isArray(tables) ? tables : [];
    this.tableListCache.set(key, { tables: list, ts: Date.now() });
    return list;
  }

  /** 失效缓存（建表/改表成功后表列表已变化） */
  private invalidateTableList(connectionId: string, databaseName: string): void {
    this.tableListCache.delete(this.tableListKey(connectionId, databaseName));
  }

  /** 手动刷新表列表（全量拉取，忽略缓存） */
  async refreshTableCache(
    connectionId: string,
    databaseName: string
  ): Promise<{ count: number }> {
    const tables = await this.getTableList(connectionId, databaseName, true);
    return { count: tables.length };
  }

  /**
   * 目标态 TableSpec 的静态校验（建表/改表共用）
   */
  private validateTableSpec(spec: TableSpec, requireColumns = true): string {
    if (!spec || typeof spec.name !== 'string' || !spec.name.trim()) {
      throw new Error('目标表名不能为空');
    }
    // 无模式方言（MongoDB 建集合）没有列定义，不强制要求至少一列
    if (requireColumns && (!Array.isArray(spec.columns) || spec.columns.length === 0)) {
      throw new Error('目标结构至少需要一列');
    }
    if (Array.isArray(spec.columns) && spec.columns.length > 0) {
      const names = new Set(spec.columns.map((c) => c.name));
      if (names.size !== spec.columns.length) {
        throw new Error('目标结构存在重名列');
      }
      for (const pk of spec.primaryKey || []) {
        if (!names.has(pk)) throw new Error(`主键列 "${pk}" 不在目标结构中`);
      }
    }
    return spec.name.trim();
  }

  /**
   * 建表计划（preview/execute 的单一出口）：目标态 TableSpec -> 建表 DDL。
   * 与改表共用 emitCreateDdl——SQLite 重建临时表、方言 syncTable 建表、
   * 前端建表全部走同一渲染出口，CREATE TABLE 不再有第二份方言实现。
   */
  private async buildCreatePlan(
    connectionId: string,
    databaseName: string,
    spec: TableSpec,
    forceRefresh = false
  ) {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = dataSource.options.type as string;
    const kind = getDialectInfo(type).kind;
    const dbService = this.getDatabaseService(type);
    const caps = ddlCapabilities(kind);
    // 无模式方言（MongoDB）：走驱动原生建集合——不生成 CREATE TABLE SQL，也不需要列定义
    const driverCreate = caps.createStrategy === 'driver';
    const tableName = this.validateTableSpec(spec, !driverCreate);

    // 方言不支持建表：作为计划内错误返回（而非抛出）——capabilities 仍要带回前端用于禁用 UI
    if (!caps.createTable) {
      return { dataSource, kind, caps, dbService, tableName, statements: [] as string[], error: `该数据库类型（${kind}）不支持通过 SQL 建表` };
    }

    // 重名检测：目标态与实时结构冲突（等价 409 语义）。
    // 预览走缓存避免每次输入都全量拉表；执行前必须 force 刷新，否则缓存会让重名检测失效。
    const tables = await this.getTableList(connectionId, databaseName, forceRefresh);
    if (tables.some((t) => tableNameEquals(kind, String(t?.name ?? ''), tableName))) {
      return { dataSource, kind, caps, dbService, tableName, statements: [] as string[], error: `表 "${tableName}" 已存在` };
    }

    // 驱动路径：无列定义、无 SQL 语句，执行阶段直接调 dbService.createTable
    if (driverCreate) {
      return { dataSource, kind, caps, dbService, tableName, statements: [] as string[], error: '' };
    }

    const desired = canonicalizeTableSpec(spec);
    const statements = emitCreateDdl(kind, desired, {
      mssqlDatabase: databaseName,
      // Oracle 的 databaseName 是 schema 名：建表必须限定 SCHEMA.TABLE，
      // 否则会落到登录账号自己的 schema（见 oracle.service.ts 的 schemaOf 说明）
      oracleSchema: kind === 'oracle' ? databaseName : undefined
    });
    return { dataSource, kind, caps, dbService, tableName, statements, error: '' };
  }

  /**
   * 预览建表：纯计算不执行。与执行同一出口生成语句，所见即所得。
   *
   * 返回约定：只返回业务数据，失败一律 throw——由统一响应层包装成 { ret: 非0, msg: 错误信息 }，
   * 不再自带 ret/message（否则会出现外层 ret 恒为 0、错误被当成成功的双层结构）。
   */
  async previewCreateTable(
    connectionId: string,
    databaseName: string,
    spec: TableSpec
  ): Promise<DdlPreview & { capabilities: DdlCapability }> {
    const plan = await this.buildCreatePlan(connectionId, databaseName, spec);
    // 注意：计划级非致命错误（方言不支持建表、表已存在）不能抛——否则 capabilities 不会返回，
    // 前端无法据此禁用提交按钮。错误以注释形式写入预览，并由前端 submitDisabledHint 展示。
    const previewText = plan.statements.length > 0
      ? plan.statements.join(';\n') + ';'
      : plan.error
        ? `-- ${plan.error}`
        : (plan.caps.createStrategy === 'driver'
          ? `-- 创建集合 "${plan.tableName}"（无模式集合，不生成建表 SQL）`
          : '');
    return {
      statements: plan.statements,
      preview: previewText,
      changeSet: null,
      capabilities: plan.caps,
      error: plan.error || null
    };
  }

  /**
   * 执行建表：与预览同一出口生成语句后执行（事务包裹）。
   */
  async executeCreateTable(
    connectionId: string,
    databaseName: string,
    spec: TableSpec
  ): Promise<DdlExecuteResult> {
    // 执行前强制刷新表列表：重名检测必须基于最新结构，不能用预览的缓存
    const plan = await this.buildCreatePlan(connectionId, databaseName, spec, true);
    if (plan.error) throw new Error(plan.error);

    // 无模式方言（MongoDB）：没有建表 SQL，直接走驱动原生建集合
    if (plan.caps.createStrategy === 'driver') {
      try {
        await plan.dbService.createTable(plan.dataSource, databaseName, { name: plan.tableName });
      } catch (error) {
        console.error('执行创建集合失败:', error);
        throw new Error(`创建集合失败: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.invalidateTableList(connectionId, databaseName); // 集合列表已变化
      // native: 无 SQL 语句但集合已实际创建——前端据此与"无修改"区分
      return { statements: plan.statements, native: true };
    }

    if (plan.statements.length === 0) throw new Error('未能生成建表语句');
    try {
      await plan.dbService.executeBatchQuery(plan.dataSource, plan.statements, { useTransaction: true });
    } catch (error) {
      console.error('执行建表失败:', error);
      throw new Error(`创建表失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.invalidateTableList(connectionId, databaseName); // 表列表已变化
    return { statements: plan.statements };
  }

  /**
   * 表结构变更计划（preview/execute 的单一出口）。
   *
   * 前端只传目标态 TableSpec；原始态由后端重读实时结构获得——
   * diff 永远基于服务端最新结构，前端缓存过期不再可能生成错误语句。
   */
  private async buildAlterPlan(
    connectionId: string,
    databaseName: string,
    tableName: string,
    spec: TableSpec
  ) {
    this.validateTableSpec(spec);

    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = dataSource.options.type as string;
    const kind = getDialectInfo(type).kind;
    const dbService = this.getDatabaseService(type);
    const caps = ddlCapabilities(kind);

    // 实时结构 = 原始态（canonicalizeTableEntity 直接消化 ColumnEntity[]）
    const columns = await dbService.getColumns(dataSource, databaseName, tableName);
    if (!Array.isArray(columns) || columns.length === 0) {
      throw new Error(`表 "${tableName}" 不存在或无法读取列信息`);
    }
    // 表列表仅用于取表注释（原始态以 getColumns 为准），走缓存即可
    const tables = await this.getTableList(connectionId, databaseName, false);
    const tableEntity = tables.find((t) => tableNameEquals(kind, String(t?.name ?? ''), tableName));

    const original = canonicalizeTableEntity({
      name: tableName,
      comment: (tableEntity?.comment as string) ?? '',
      columns
    });
    const desired = canonicalizeTableSpec(spec);
    const changeSet = diffTable(original, desired);

    // 方言能力之外的变更：作为计划内错误返回，不生成注定失败的语句
    //（如 SQL Server 的主键约束名是自动生成的，DROP CONSTRAINT 无从构造）
    let error = '';
    if (changeSet.primaryKey && !caps.alterPrimaryKey) {
      error = `该数据库类型（${kind}）不支持修改主键`;
    }

    // SQL Server / SAP HANA：删除现有主键必须知道真实的约束名，回查系统表获取。
    // 仅在「已有主键需要 DROP」时才必需；纯新增主键的约束名由我们自己指定。
    const needsPkDrop = !!changeSet.primaryKey && changeSet.primaryKey.from.length > 0;
    let mssqlPkConstraintName: string | undefined;
    let sapPkConstraintName: string | undefined;
    if (!error && needsPkDrop && (kind === 'mssql' || kind === 'sap')) {
      const svc = dbService as any;
      if (typeof svc.getPrimaryKeyConstraintName === 'function') {
        const constraintName = (await svc.getPrimaryKeyConstraintName(dataSource, databaseName, tableName)) || undefined;
        if (kind === 'mssql') mssqlPkConstraintName = constraintName;
        else sapPkConstraintName = constraintName;
      }
      if (kind === 'mssql' ? !mssqlPkConstraintName : !sapPkConstraintName) {
        error = '无法定位该表的主键约束名，无法修改主键';
      }
    }

    // SQL Server：默认值约束名同样是自动生成的，只要某列要删/改默认值就需回查真实名。
    let mssqlDefaultConstraintNames: Record<string, string> | undefined;
    if (!error && kind === 'mssql' && changeSet.modified.some((m) => m.fields.includes('default'))) {
      const svc = dbService as any;
      if (typeof svc.getDefaultConstraintNames === 'function') {
        mssqlDefaultConstraintNames = await svc.getDefaultConstraintNames(dataSource, databaseName, tableName);
      }
    }

    const alterDdlOptions: import('../../core/schema/ddl-emitter').AlterDdlOptions | undefined =
      mssqlPkConstraintName || sapPkConstraintName || mssqlDefaultConstraintNames || kind === 'oracle'
        ? {
            ...(mssqlPkConstraintName ? { mssqlPkConstraintName } : {}),
            ...(sapPkConstraintName ? { sapPkConstraintName } : {}),
            ...(mssqlDefaultConstraintNames ? { mssqlDefaultConstraintNames } : {}),
            ...(kind === 'oracle' ? { oracleSchema: databaseName } : {})
          }
        : undefined;
    const statements = error ? [] : emitAlterDdl(kind, original, desired, alterDdlOptions);
    return {
      dataSource,
      kind,
      caps,
      dbService,
      statements,
      changeSet,
      error,
      // 诊断用：实时表列名 vs 目标列名（"没有检测到任何修改"时让前端直接展示，
      // 用户即可确认"新增的字段其实已存在于实时表"；若 target 有而 live 没有则暴露引擎 bug）
      liveColumns: original.columns.map((c) => c.name),
      targetColumns: desired.columns.map((c) => c.name)
    };
  }

  /**
   * 预览表结构变更：纯计算不执行。preview 与 execute 共用 buildAlterPlan，
   * 所见即所得。
   */
  async previewAlterTable(
    connectionId: string,
    databaseName: string,
    tableName: string,
    spec: TableSpec
  ): Promise<DdlPreview & { capabilities: DdlCapability }> {
    const plan = await this.buildAlterPlan(connectionId, databaseName, tableName, spec);
    // 与 previewCreateTable 同理：计划级非致命错误不抛，确保 capabilities 返回以驱动 UI 禁用。
    const previewText = plan.statements.length > 0
      ? plan.statements.join(';\n') + ';'
      : (plan.error ? `-- ${plan.error}` : '');
    return {
      statements: plan.statements,
      preview: previewText,
      changeSet: plan.changeSet,
      capabilities: plan.caps,
      error: plan.error || null
    };
  }

  /**
   * 执行表结构变更：与预览同一出口生成语句后执行（事务包裹，失败整体回滚）。
   */
  async executeAlterTable(
    connectionId: string,
    databaseName: string,
    tableName: string,
    spec: TableSpec
  ): Promise<{ statements: string[] }> {
    const plan = await this.buildAlterPlan(connectionId, databaseName, tableName, spec);
    if (plan.error) throw new Error(plan.error);
    // 无变更是正常情况（如"改了又改回"），由调用方按 statements 为空给出提示，不当作错误
    if (plan.statements.length === 0) return { statements: [] };
    if (plan.caps.alterStrategy === 'unsupported') {
      throw new Error(`该数据库类型（${plan.kind}）不支持在线修改表结构`);
    }
    try {
      await plan.dbService.executeBatchQuery(plan.dataSource, plan.statements, { useTransaction: true });
    } catch (error) {
      console.error('执行表结构变更失败:', error);
      throw new Error(`修改表结构失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.invalidateTableList(connectionId, databaseName); // 表结构/表名可能已变化
    return { statements: plan.statements };
  }

  /**
   * 同步表结构和数据到其他数据库
   */
  async syncTable(connectionId: string, syncConfig: any): Promise<any> {
    // 手动配置目标库时创建的是一次性连接（不进缓存），必须在本方法结束时显式销毁，
    // 否则每跑一次同步就泄漏一个连接池，长期使用会耗尽服务端 max_connections
    let tempTargetDataSource: DataSource | undefined;
    try {
      const { source, target, options } = syncConfig;
      
      // 获取源数据库连接
      const sourceDataSource = await this.connectionService.getActiveConnection(connectionId, source.database);
      const sourceService = this.getDatabaseService(sourceDataSource.options.type as string);

      // 创建目标数据库连接
      let targetDataSource;
      let targetService;
      let targetDatabaseName;
      
      if (target.connectionId) {
        // 使用已配置的连接
        const dbName = target.database || source.database;
        targetDataSource = await this.connectionService.getActiveConnection(target.connectionId, dbName);
        targetService = this.getDatabaseService(targetDataSource.options.type as string);
        targetDatabaseName = dbName;
      } else {
        // 使用手动配置的连接
        targetDataSource = await this.connectionService.createTemporaryConnection({
          type: target.dbType,
          host: target.host,
          port: target.port,
          username: target.username,
          password: target.password,
          database: target.database
        });
        tempTargetDataSource = targetDataSource;
        targetService = this.getDatabaseService(target.dbType);
        targetDatabaseName = target.database;
      }

      const syncResults = [];

      // 处理单个表
      const sourceTableName = source.tableName;
      const tableSyncResult = {
        tableName: sourceTableName,
        structureSynced: false,
        dataSynced: false,
        rowsSynced: 0,
        messages: []
      };

      try {
        // 获取源表结构
        const tableStructure = await sourceService.getTableStructure(sourceDataSource, source.database, sourceTableName);
        const columns = tableStructure.columns;
        const targetKind = targetService.getDatabaseType() as DialectKind;

        // 同步表结构
        if (options.syncStructure) {
          console.log(`开始同步表结构: ${sourceTableName} -> ${target.tableName}`);
          tableSyncResult.messages.push(`开始同步表结构: ${sourceTableName} -> ${target.tableName}`);
          
          // 检查目标表是否存在：Oracle/PG 等方言的数据字典返回的表名大小写与配置里写的不一致
          // （Oracle 返回 T_ACCOUNT，配置常写 t_account），=== 会误判为"不存在"进而 CREATE 触发 ORA-00955。
          // 复用与建表重名检测相同的方言语义判断，ClickHouse/MongoDB 仍严格区分大小写。
          const targetTables = await targetService.getTables(targetDataSource, targetDatabaseName);
          const tableExists = targetTables.some(t =>
            tableNameEquals(targetKind, String(t?.name ?? ''), String(target.tableName))
          );

          if (tableExists) {
            if (options.dropIfExists) {
              tableSyncResult.messages.push(`目标表已存在，删除表: ${target.tableName}`);
              await targetService.dropTable(targetDataSource, targetDatabaseName, target.tableName);
            } else {
              tableSyncResult.messages.push(`目标表已存在，跳过表结构同步`);
            }
          }

          if (!tableExists || options.dropIfExists) {
            tableSyncResult.messages.push(`创建目标表: ${target.tableName}`);
            await targetService.createTable(targetDataSource, targetDatabaseName, {
              name: target.tableName,
              columns: columns,
              comment: tableStructure.comment
            });
            tableSyncResult.structureSynced = true;
          }
        }

        // 同步表数据
        if (options.syncData) {
          tableSyncResult.messages.push(`开始同步表数据: ${sourceTableName} -> ${target.tableName}`);

          // 数据阶段与 DDL 阶段对称：按「目标列类型」转换值（布尔/位/零日期/空串/自增列），
          // 否则 PG boolean → SQLite、MySQL BIT → Oracle、PG GENERATED ALWAYS 等组合会直接报错。
          let targetColumns: any[] = columns;
          if (targetKind !== 'mongodb') {
            targetColumns = await targetService.getColumns(targetDataSource, targetDatabaseName, target.tableName);
          }
          const targetCanonicalTable = targetKind === 'mongodb'
            ? { columns: [] as any[], primaryKey: [] as string[] }
            : canonicalizeTableEntity({ name: target.tableName, columns: targetColumns });
          const targetCanonical = targetCanonicalTable.columns;
          const targetPrimaryKeys = targetCanonicalTable.primaryKey;
          const sourceKind = sourceService.getDatabaseType() as DialectKind;
          // overrideExisting 只在有标准 upsert 语法的方言生效；其余方言显式告警，不静默失效
          if (options.overrideExisting && !targetService.supportsInsertConflict(targetKind)) {
            tableSyncResult.messages.push(
              `目标数据库（${targetKind}）不支持「覆盖已存在数据」，重复键将按普通 INSERT 处理并可能报错`
            );
          }

          // 分页读取 + 分批写入：批大小按目标方言的绑定变量上限计算（MSSQL 2100、SQLite 999）
          const readPageSize = 1000;
          const batchSize = Math.max(1, safeBatchSize(targetKind, targetCanonical.length || 1, readPageSize));
          // OFFSET 分页无 ORDER BY 时跨页可能重复/漏行；用源表主键生成各方言的稳定排序键
          const syncOrderBy = sourceService.getSyncOrderBy(columns);
          let page = 1;
          let totalRows = 0;

          while (true) {
            // 统一走 getTableData 而不是自己拼 LIMIT/OFFSET：
            // 各方言分页语法不同（MSSQL/Oracle 用 OFFSET/FETCH，MongoDB 根本没有 SQL），
            // 这里复用各服务已实现的分页读取，避免同步功能只对 MySQL/SQLite 可用。
            const sourceData = (await sourceService.getTableData(
              sourceDataSource,
              source.database,
              sourceTableName,
              page,
              readPageSize,
              undefined,
              syncOrderBy
            )).data;

            if (sourceData.length === 0) {
              break;
            }

            // 插入数据到目标表；文档库的 ObjectId/嵌套对象不能直接绑定给关系库驱动。
            let rowsForTarget: Record<string, any>[];
            if (targetKind === 'mongodb') {
              rowsForTarget = sourceData;
            } else {
              const converted = convertRowsForTarget(sourceData, {
                targetKind,
                targetColumns: targetCanonical,
                sourceKind
              });
              if (converted.skippedAutoIncrementColumns.length > 0) {
                const skipped = converted.skippedAutoIncrementColumns.join(', ');
                tableSyncResult.messages.push(`自增列由目标库生成，未显式写入: ${skipped}`);
              }
              if (converted.unmatchedKeys.length > 0) {
                tableSyncResult.messages.push(`目标表无对应列，已跳过: ${converted.unmatchedKeys.join(', ')}`);
              }
              rowsForTarget = normalizeSyncRowsForRelational(converted.rows);
            }
            // 本页所有批次在同一事务内提交：中途失败时整页回滚，不留半批数据。
            // 无事务能力的方言（ClickHouse/MongoDB）与测试桩降级为逐批直接写入。
            const writeRows = async (writer: any) => {
              for (let i = 0; i < rowsForTarget.length; i += batchSize) {
                const batch = rowsForTarget.slice(i, i + batchSize);
                if (options.bulkInsert) {
                  await targetService.bulkInsert(writer, targetDatabaseName, target.tableName, batch, options.overrideExisting, targetPrimaryKeys);
                } else {
                  for (const row of batch) {
                    await targetService.insertData(writer, targetDatabaseName, target.tableName, row, options.overrideExisting, targetPrimaryKeys);
                  }
                }
              }
            };
            const canTransaction =
              targetKind !== 'mongodb' &&
              targetKind !== 'clickhouse' &&
              typeof (targetDataSource as any).transaction === 'function';
            if (canTransaction) {
              await (targetDataSource as any).transaction(async (manager: any) => writeRows(manager));
            } else {
              await writeRows(targetDataSource);
            }

            totalRows += sourceData.length;
            tableSyncResult.messages.push(`已同步 ${totalRows} 行数据`);
            page += 1;
          }

          tableSyncResult.dataSynced = true;
          tableSyncResult.rowsSynced = totalRows;
          tableSyncResult.messages.push(`数据同步完成，共同步 ${totalRows} 行`);
        }

        syncResults.push(tableSyncResult);
      } catch (error: any) {
        console.error(`同步表 ${sourceTableName} 失败:`, error);
        tableSyncResult.messages.push(`同步失败: ${error instanceof Error ? error.message : String(error)}`);
        syncResults.push(tableSyncResult);
        throw error;
      }
      finally {
        console.log(tableSyncResult.messages);
      }
      return { tables: syncResults };
    } catch (error: any) {
      console.error('同步表失败:', error);
     throw error;
    } finally {
      if (tempTargetDataSource) {
        try {
          await tempTargetDataSource.destroy();
        } catch (error) {
          console.error('销毁同步目标临时连接失败:', error);
        }
      }
    }
  }

  /**
   * 获取视图列表
   */
  async getViews(connectionId: string, databaseName: string): Promise<any[]> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getViews(dataSource, databaseName);
  }

  /**
   * 获取视图定义
   */
  async getViewDefinition(connectionId: string, databaseName: string, viewName: string): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getViewDefinition(dataSource, databaseName, viewName);
  }

  /**
   * 获取存储过程列表
   */
  async getProcedures(connectionId: string, databaseName: string): Promise<any[]> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getProcedures(dataSource, databaseName);
  }

  /**
   * 获取存储过程定义
   */
  async getProcedureDefinition(connectionId: string, databaseName: string, procedureName: string): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.getProcedureDefinition(dataSource, databaseName, procedureName);
  }

  /**
   * 测试数据库连接
   */
  async testConnection(connectionId: string): Promise<boolean> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.testConnection(dataSource);
  }

  /**
   * 获取支持的数据库类型
   */
  getSupportedDatabaseTypes() {
    return [
      {
        value: 'mysql',
        label: 'MySQL',
        icon: 'bi-database',
        defaultPort: 3306,
        description: 'MySQL数据库',
        features: {
          supportSchemas: false,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true
        }
      },
      {
        value: 'postgres',
        label: 'PostgreSQL',
        icon: 'bi-database',
        defaultPort: 5432,
        description: 'PostgreSQL数据库',
        features: {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportEnum: true
        }
      },
      {
        value: 'sqlite',
        label: 'SQLite',
        icon: 'bi-database',
        defaultPort: null,
        description: 'SQLite数据库文件',
        features: {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: false,
          supportArrays: false
        }
      },
      {
        value: 'oracle',
        label: 'Oracle',
        icon: 'bi-database',
        defaultPort: 1521,
        description: 'Oracle数据库',
        features: {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: false,
          supportArrays: false,
          supportSequences: true,
          supportSynonyms: true
        }
      },
      {
        value: 'mssql',
        label: 'SQL Server',
        icon: 'bi-database',
        defaultPort: 1433,
        description: 'Microsoft SQL Server',
        features: {
          supportSchemas: false,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: false,
          supportStoredProcedures: true
        }
      },
      {
        value: 'cockroachdb',
        label: 'CockroachDB',
        icon: 'bi-database',
        defaultPort: 26257,
        description: 'CockroachDB分布式SQL数据库',
        features: {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportEnum: true,
          supportDistributed: true
        }
      },
      {
        value: 'mongodb',
        label: 'MongoDB',
        icon: 'bi-database',
        defaultPort: 27017,
        description: 'MongoDB文档数据库（实验性）',
        experimental: true,
        features: {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: false,
          supportViews: false,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportDocuments: true,
          supportNoSQL: true,
          // 数据层能力：文档型、无 SQL 编辑器（前端据此切文档模式 UI）
          dataModel: 'document',
          supportSqlEditor: false
        }
      },
      {
        value: 'sap',
        label: 'SAP HANA',
        icon: 'bi-database',
        defaultPort: 39013,
        description: 'SAP HANA内存数据库（实验性）',
        // 实验性：依赖未随默认依赖安装的 @sap/hana-client 驱动，且官方无免费 Docker 镜像，
        // 本仓库尚未做端到端运行验证。驱动缺失时会给出明确的安装提示。
        experimental: true,
        driverPackage: '@sap/hana-client',
        features: {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: false,
          supportInMemory: true,
          supportHighPerformance: true
        }
      },
      {
        value: 'clickhouse',
        label: 'ClickHouse',
        icon: 'bi-database',
        defaultPort: 8123,
        description: 'ClickHouse列式OLAP数据库',
        features: {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: false,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportDistributed: true,
          supportHighPerformance: true
        }
      },
      {
        value: 'remote',
        label: '远程代理服务',
        icon: 'bi-cloud',
        defaultPort: null,
        description: '通过 HTTP 代理访问远程 db_tool 服务端的数据库',
        features: {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: false,
          supportViews: false,
          supportFullTextSearch: false,
          supportJson: false
        }
      }
    ].map((t: any) => ({
      ...t,
      // 数据层能力默认值：关系型 + 支持 SQL；文档型（MongoDB）在自身 features 中覆盖
      features: { dataModel: 'relational', supportSqlEditor: true, ...(t.features || {}) }
    }));
  }

  /**
   * 创建数据库
   */
  async createDatabase(connectionId: string, databaseName: string, options?: any): Promise<void> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.createDatabase(dataSource, databaseName, options);
  }

  /**
   * 删除数据库
   */
  async dropDatabase(connectionId: string, databaseName: string): Promise<void> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.dropDatabase(dataSource, databaseName);
  }

  /**
   * 导出数据库架构
   */
  async exportSchema(connectionId: string, databaseName: string): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.exportSchema(dataSource, databaseName);
  }

  /**
   * 导出单张表的结构 SQL（表详情「导出表结构」用）。
   *
   * 与整库 exportSchema 共用同一 DDL 出口 emitCreateDdl，避免前端再自拼 CREATE TABLE
   * （前端自拼会把复合主键写成多个 PRIMARY KEY、函数默认值加引号、自增/注释语法按 MySQL 写死）。
   * 索引与外键沿用各方言 quoteIdentifier，保证与整库导出一致。
   */
  async exportTableSchema(connectionId: string, databaseName: string, tableName: string): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const kind = dataSource.options.type as string;
    const databaseService = this.getDatabaseService(kind) as any;

    // ClickHouse 的 exportSchema 走 SHOW CREATE TABLE（引擎原生 DDL，最忠实），直接从整库结果里取
    // `SHOW CREATE TABLE` 语句；其余方言按实时列/索引/外键经 emitCreateDdl 渲染。
    if (kind === 'clickhouse') {
      const full = await databaseService.exportSchema(dataSource, databaseName);
      const match = new RegExp(`CREATE TABLE[^;]*${tableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^;]*;`, 'i').exec(full);
      return match ? match[0] + '\n' : full;
    }

    const columns = await databaseService.getColumns(dataSource, databaseName, tableName);
    const indexes = await databaseService.getIndexes(dataSource, databaseName, tableName);
    const foreignKeys = await databaseService.getForeignKeys(dataSource, databaseName, tableName);
    const canonical = canonicalizeTableEntity({ name: tableName, columns });
    const q = (n: string) => databaseService.quoteIdentifier(n);

    let sql = `-- 表结构: ${tableName}\n`;
    for (const stmt of emitCreateDdl(kind as any, canonical, { oracleSchema: databaseName })) {
      sql += stmt + ';\n';
    }
    sql += '\n';
    for (const index of indexes) {
      if (index.type === 'PRIMARY' || index.name.toUpperCase() === 'PRIMARY') continue;
      sql += `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${q(index.name)} ON ${q(tableName)} (${index.columns.map(q).join(', ')});\n`;
    }
    for (const fk of foreignKeys) {
      sql += `ALTER TABLE ${q(tableName)} ADD CONSTRAINT ${q(fk.name)} FOREIGN KEY (${q(fk.column)}) ` +
        `REFERENCES ${q(fk.referencedTable)} (${q(fk.referencedColumn)})` +
        `${fk.onDelete ? ` ON DELETE ${fk.onDelete}` : ''}${fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : ''};\n`;
    }
    return sql;
  }

  /**
   * 查看数据库日志
   */
  async viewLogs(connectionId: string, databaseName?: string, limit: number = 100): Promise<any[]> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.viewLogs(dataSource, databaseName, limit);
  }

  /**
   * 备份数据库
   */
  async backupDatabase(connectionId: string, databaseName: string, options?: any): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    const result = await databaseService.backupDatabase(dataSource, databaseName, options);
    const scheduleId = options?.scheduleId;
    // 让定时任务的 scheduleId 在返回提示中可见，便于定位是哪条计划产生的备份。
    return scheduleId ? `${result}[schedule:${scheduleId}]` : result;
  }

  /**
   * 恢复数据库
   */
  async restoreDatabase(connectionId: string, databaseName: string, filePath: string, options?: any): Promise<void> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.restoreDatabase(dataSource, databaseName, filePath, options);
  }

  /**
   * 获取数据库统计信息
   */
  async getDatabaseStats(connectionId: string, databaseName: string): Promise<any> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    
    const tables = await databaseService.getTables(dataSource, databaseName);
    const tableCount = tables.length;
    const size = await databaseService.getDatabaseSize(dataSource, databaseName);
    
    return {
      tableCount,
      size,
      tables: tables.map(table => ({
        name: table.name,
        rowCount: table.rowCount || 0,
        size: table.dataSize || 0
      }))
    };
  }

  /**
   * 维护操作（OPTIMIZE / ANALYZE / REPAIR）的方言适配。
   *
   * 原先三个方法对所有连接都拼 MySQL 语法，PostgreSQL/SQLite/MongoDB 等
   * 必然报错；CLI 侧早已明确拒绝非 MySQL。这里按方言给出等价语句或清晰
   * 的「不支持」结果，而不是让驱动抛原始 SQL 错误。
   */
  private async runMaintenance(
    connectionId: string,
    databaseName: string,
    action: 'optimize' | 'analyze' | 'repair'
  ): Promise<any> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = String(dataSource.options.type || '');
    const info = getDialectInfo(type);
    const databaseService = this.getDatabaseService(type);
    const tables = await databaseService.getTables(dataSource, databaseName);
    const q = (name: string) => quoteIdentifier(type, name);
    const unsupported = (table: string) => ({
      table,
      success: false,
      error: `${action} 暂不支持 ${info.label}（仅 MySQL / PostgreSQL / SQLite 提供等价操作）`
    });

    // SQLite 的 VACUUM / integrity_check 作用于整库，不能按表重复执行
    if (info.kind === 'sqlite' && action !== 'analyze') {
      const sql = action === 'optimize' ? 'VACUUM' : 'PRAGMA integrity_check';
      try {
        const result = await dataSource.query(sql);
        return { results: [{ table: '*', success: true, sql, result }], dialect: info.kind };
      } catch (e: any) {
        return { results: [{ table: '*', success: false, sql, error: e?.message || String(e) }], dialect: info.kind };
      }
    }

    const statementFor = (table: string): string | null => {
      switch (info.kind) {
        case 'mysql':
          return `${action.toUpperCase()} TABLE ${q(table)}`;
        case 'postgres':
        case 'cockroachdb':
          if (action === 'analyze') return `ANALYZE ${q(table)}`;
          if (action === 'optimize') return `VACUUM ANALYZE ${q(table)}`;
          return null;
        case 'sqlite':
          return action === 'analyze' ? `ANALYZE ${q(table)}` : null;
        default:
          return null;
      }
    };

    const results: any[] = [];
    for (const table of tables) {
      const sql = statementFor(table.name);
      if (!sql) {
        results.push(unsupported(table.name));
        continue;
      }
      try {
        const result = await dataSource.query(sql);
        results.push({ table: table.name, success: true, sql, result });
      } catch (e: any) {
        results.push({ table: table.name, success: false, sql, error: e?.message || String(e) });
      }
    }
    return { results, dialect: info.kind };
  }

  /**
   * 批量导入：文件解析在浏览器完成，这里接收行数组并走各方言 bulkInsert。
   * 按表结构过滤未知列并做轻量类型转换（CSV 里一切都是字符串）。
   */
  async importData(
    connectionId: string,
    databaseName: string,
    tableName: string,
    rows: any[]
  ): Promise<{ imported: number; table: string }> {
    if (!Array.isArray(rows)) throw new Error('rows must be an array');
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = String(dataSource.options.type || '');
    const service = this.getDatabaseService(type);

    // MongoDB 是 schemaless：空集合 getColumns 返回空，不能按列归一化把全部文档过滤掉。
    if (type === 'mongodb') {
      const docs = rows.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
      if (docs.length === 0) return { imported: 0, table: tableName };
      await service.bulkInsert(dataSource, databaseName, tableName, docs);
      return { imported: docs.length, table: tableName };
    }

    const columns = await service.getColumns(dataSource, databaseName, tableName);
    const knownNames = new Set(
      (Array.isArray(columns) ? columns : [])
        .map((column: any) => String(column?.name ?? '').trim())
        .filter(Boolean)
    );
    // 纯函数保留所有输入行的列全集；导入时仍需跳过完全不含已知列的空行。
    const clean = normalizeImportRows(rows, columns).filter((_, index) => {
      const row = rows[index];
      return !!row && typeof row === 'object' &&
        Object.keys(row).some((key) => knownNames.has(key.trim()));
    });

    if (clean.length === 0) return { imported: 0, table: tableName };
    await service.bulkInsert(dataSource, databaseName, tableName, clean);
    return { imported: clean.length, table: tableName };
  }

  /** 优化数据库 */
  async optimizeDatabase(connectionId: string, databaseName: string): Promise<any> {
    return this.runMaintenance(connectionId, databaseName, 'optimize');
  }

  /** 分析表 */
  async analyzeTables(connectionId: string, databaseName: string): Promise<any> {
    return this.runMaintenance(connectionId, databaseName, 'analyze');
  }

  /** 修复表 */
  async repairTables(connectionId: string, databaseName: string): Promise<any> {
    return this.runMaintenance(connectionId, databaseName, 'repair');
  }

  /**
   * 只读健康检查：能执行完整性检查的方言执行真实检查，其余明确降级为索引有效性或 unsupported。
   * 不调用任何 repair/optimize 操作，避免把健康检查变成写操作。
   */
  async checkDatabaseHealth(connectionId: string, databaseName: string): Promise<any> {
    const startedAt = Date.now();
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = String(dataSource.options.type || '');
    const info = getDialectInfo(type);
    const service = this.getDatabaseService(type);
    const mode = getHealthCheckMode(info.kind);
    const checks: any[] = [];
    const maxTables = 50;
    const reasonOf = (error: any): string => {
      const message = error?.message ? String(error.message) : String(error);
      return message.split('\n')[0] ?? '';
    };
    const push = (checkKey: string, status: string, detail?: any, target?: string) => {
      checks.push({
        checkKey,
        status,
        ...(target ? { target } : {}),
        ...(detail ? { detail } : {}),
        durationMs: Date.now() - startedAt
      });
    };

    try {
      const connected = info.kind === 'mongodb'
        ? Array.isArray(await service.getDatabases(dataSource))
        : await service.testConnection(dataSource);
      if (!connected) throw new Error('连通性检查失败');
      push('connectivity', 'healthy');
    } catch (error: any) {
      push('connectivity', 'error', { reasonCode: 'CONNECTIVITY_FAILED', reason: reasonOf(error) });
    }

    let tables: any[] = [];
    let inventoryOk = false;
    try {
      tables = (await service.getTables(dataSource, databaseName)) || [];
      inventoryOk = true;
      push('table_inventory', 'healthy', { tableCount: tables.length });
    } catch (error: any) {
      push('table_inventory', 'error', { reasonCode: 'TABLE_LIST_UNAVAILABLE', reason: reasonOf(error) });
    }

    const visibleTables = tables.slice(0, maxTables);
    if (!inventoryOk) {
      push('index_stats', 'skipped', { reasonCode: 'TABLE_LIST_UNAVAILABLE', reason: '表清单不可用，跳过索引统计' });
    } else {
      try {
        let indexCount = 0;
        for (const table of visibleTables) {
          const indexes = await service.getIndexes(dataSource, databaseName, table.name);
          indexCount += Array.isArray(indexes) ? indexes.length : 0;
        }
        push('index_stats', 'healthy', {
          tableCount: visibleTables.length,
          totalTableCount: tables.length,
          indexCount,
          partial: tables.length > maxTables
        });
      } catch (error: any) {
        push('index_stats', 'error', { reason: reasonOf(error) });
      }
    }

    if (!inventoryOk) {
      push(mode === 'index-only' ? 'index_validity' : 'table_integrity', 'skipped', { reasonCode: 'TABLE_LIST_UNAVAILABLE', reason: '表清单不可用，跳过明细检查' });
    } else if (mode === 'integrity') {
      switch (info.kind) {
        case 'sqlite': {
          try {
            const result = await dataSource.query('PRAGMA integrity_check');
            const first = Array.isArray(result) && result.length ? result[0] : undefined;
            const value = first ? (first.integrity_check ?? Object.values(first)[0]) : undefined;
            const ok = String(value ?? '').toLowerCase() === 'ok';
            push('table_integrity', ok ? 'healthy' : 'error', {
              ...(ok ? {} : { raw: result, reasonCode: 'SQLITE_INTEGRITY_CHECK_FAILED', reason: 'integrity_check 未返回 ok' })
            }, '*');
          } catch (error: any) {
            push('table_integrity', 'error', { reason: reasonOf(error) }, '*');
          }
          break;
        }
        case 'mysql':
          for (const table of visibleTables) {
            const sql = `CHECK TABLE ${quoteIdentifier(type, String(table.name))}`;
            try {
              const result = await dataSource.query(sql);
              const rows = Array.isArray(result) ? result : result ? [result] : [];
              const failures = rows.filter((row: any) =>
                /error/i.test(String(row?.Msg_type ?? '')) || /error/i.test(String(row?.Msg_text ?? '')));
              if (failures.length > 0) {
                push('table_integrity', 'error', {
                  sql,
                  raw: failures,
                  reasonCode: 'MYSQL_CHECK_TABLE_ERROR',
                  reason: String(failures[0]?.Msg_text || 'CHECK TABLE 返回错误')
                }, String(table.name));
              } else {
                push('table_integrity', 'healthy', { raw: result }, String(table.name));
              }
            } catch (error: any) {
              push('table_integrity', 'error', { sql, reason: reasonOf(error) }, String(table.name));
            }
          }
          break;
        case 'mssql':
          for (const table of visibleTables) {
            const name = String(table.name).replace(/'/g, "''");
            const sql = `DBCC CHECKTABLE('${name}') WITH NO_INFOMSGS`;
            try {
              const result = await dataSource.query(sql);
              push('table_integrity', 'healthy', { raw: result }, String(table.name));
            } catch (error: any) {
              push('table_integrity', 'error', { sql, reason: reasonOf(error) }, String(table.name));
            }
          }
          break;
        case 'mongodb':
          for (const table of visibleTables) {
            try {
              const nativeDb = (dataSource.driver as any)?.queryRunner?.databaseConnection?.db?.(databaseName);
              if (!nativeDb) throw new Error('无法获取 MongoDB 原生数据库句柄');
              const result = await nativeDb.collection(String(table.name)).validate();
              const ok = result?.valid !== false && result?.ok !== 0;
              push('table_integrity', ok ? 'healthy' : 'error', ok ? undefined : { raw: result }, String(table.name));
            } catch (error: any) {
              push('table_integrity', 'error', { reason: reasonOf(error) }, String(table.name));
            }
          }
          break;
      }
    } else if (mode === 'index-only') {
      if (info.kind === 'cockroachdb') {
        push('unsupported', 'unsupported', {
          reasonCode: 'COCKROACH_INDEX_VALIDITY_UNSUPPORTED',
          reason: 'CockroachDB 未提供等价的只读索引有效性检查'
        });
      } else {
        try {
          const rows = await dataSource.query(`
            SELECT COUNT(*) AS invalid_indexes
            FROM pg_index i
            JOIN pg_class c ON c.oid = i.indrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE NOT i.indisvalid
              AND n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
          `);
          const first = Array.isArray(rows) && rows.length ? rows[0] : {};
          const invalid = Number(first.invalid_indexes ?? first.count ?? 0);
          push('index_validity', invalid === 0 ? 'healthy' : 'error', { invalidIndexes: invalid });
        } catch (error: any) {
          push('index_validity', 'error', { reason: reasonOf(error) });
        }
      }
    } else {
      const reasonCode = info.kind === 'clickhouse'
        ? 'CLICKHOUSE_INTEGRITY_UNSUPPORTED'
        : info.kind === 'oracle'
          ? 'ORACLE_INTEGRITY_UNSUPPORTED'
          : 'INTEGRITY_UNSUPPORTED';
      const reason = info.kind === 'clickhouse'
        ? 'ClickHouse 的 CHECK TABLE 不能经当前 SQL 通道执行，暂不提供只读完整性检查'
        : info.kind === 'oracle'
          ? 'Oracle 结构校验需要额外权限且开销较大，健康检查暂不执行'
          : '当前数据库类型没有可用的只读完整性检查';
      push('unsupported', 'unsupported', { reasonCode, reason });
    }

    const summary = {
      healthy: checks.filter((check) => check.status === 'healthy').length,
      error: checks.filter((check) => check.status === 'error').length,
      unsupported: checks.filter((check) => check.status === 'unsupported').length,
      skipped: checks.filter((check) => check.status === 'skipped').length
    };
    const overallStatus = summary.error > 0
      ? 'error'
      : summary.unsupported > 0 ? 'unsupported'
        : summary.skipped > 0 ? 'skipped' : 'healthy';
    return {
      dialect: info.kind,
      mode,
      integritySupported: mode === 'integrity',
      checks,
      summary,
      overallStatus,
      truncated: tables.length > maxTables,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt
    };
  }

  /** 本进程采集的慢查询（按耗时倒序） */
  getSlowQueries(connectionId?: string, minDurationMs?: number, limit?: number): any[] {
    if (!connectionId) throw new Error('Missing connection id');
    return listSlowQueries({ connectionId, minDurationMs, limit });
  }

  clearSlowQueries(connectionId?: string): number {
    if (!connectionId) throw new Error('Missing connection id');
    return clearSlowQueries(connectionId);
  }

  /** 只读 EXPLAIN：拒绝写语句和多语句，避免 EXPLAIN ANALYZE 造成副作用 */
  async explainQuery(connectionId: string, sql: string, databaseName?: string): Promise<any> {
    if (!isSafeReadOnlySql(sql)) {
      return {
        supported: false,
        reasonCode: 'EXPLAIN_UNSAFE_SQL',
        reason: '只能分析单条无副作用的 SELECT/WITH/SHOW/EXPLAIN 语句'
      };
    }

    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = String(dataSource.options.type || '');
    const info = getDialectInfo(type);
    const statement = String(sql).trim();
    const base = { dialect: info.kind, sql: statement };

    if (info.kind === 'mongodb') {
      return {
        ...base,
        supported: false,
        reasonCode: 'EXPLAIN_MONGODB_UNSUPPORTED',
        reason: 'MongoDB 不支持 SQL EXPLAIN，请使用聚合管道的 explain'
      };
    }

    let explainSql = '';
    if (/^EXPLAIN\b/i.test(statement)) {
      explainSql = statement;
    } else {
      switch (info.kind) {
        case 'mysql':
          explainSql = `EXPLAIN ${statement}`;
          break;
        case 'postgres':
        case 'cockroachdb':
          explainSql = `EXPLAIN (FORMAT JSON) ${statement}`;
          break;
        case 'sqlite':
          explainSql = `EXPLAIN QUERY PLAN ${statement}`;
          break;
        case 'clickhouse':
          explainSql = `EXPLAIN ${statement}`;
          break;
        default:
          return {
            ...base,
            supported: false,
            reasonCode: 'EXPLAIN_DIALECT_UNSUPPORTED',
            reason: '当前数据库类型暂未提供安全的 EXPLAIN 通道'
          };
      }
    }

    try {
      const plan = await dataSource.query(explainSql);
      return { ...base, explainSql, supported: true, plan };
    } catch (error: any) {
      const reason = error?.message ? String(error.message).split('\n')[0] : String(error);
      return { ...base, explainSql, supported: false, reasonCode: 'EXPLAIN_FAILED', reason };
    }
  }

  /** 查询分析：只读 EXPLAIN + 归一化树 + 索引建议 + 本进程慢查询归因 */
  async analyzeQueryPlan(connectionId: string, sql: string, databaseName?: string): Promise<any> {
    const explained = await this.explainQuery(connectionId, sql, databaseName);
    const analyzedAt = new Date().toISOString();
    if (!explained.supported) {
      return {
        ...explained,
        tree: null,
        planStats: null,
        issues: [],
        suggestions: [],
        slowQuery: null,
        analyzedAt
      };
    }

    const normalized = normalizePlan(explained.dialect, explained.plan);
    const samples = listSlowQueries({ connectionId, limit: 200 })
      .filter((item) => item.sql === redactSqlForMetrics(sql));
    const maxMs = samples.reduce((max, item) => Math.max(max, item.durationMs), 0);
    const avgMs = samples.length
      ? Math.round((samples.reduce((sum, item) => sum + item.durationMs, 0) / samples.length) * 100) / 100
      : 0;

    const indexesByTable: Record<string, any[]> = {};
    try {
      const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
      const service = this.getDatabaseService(String(dataSource.options.type || ''));
      const dbName = databaseName || String((dataSource.options as any).database || '');
      for (const table of collectRelations(normalized).slice(0, 5)) {
        try {
          indexesByTable[table] = await service.getIndexes(dataSource, dbName, table);
        } catch {
          indexesByTable[table] = [];
        }
      }
    } catch {
      // 取索引失败不影响已拿到的执行计划：降级为无索引上下文的建议
    }

    return {
      ...explained,
      tree: normalized.root,
      planStats: {
        nodeCount: normalized.nodeCount,
        rawRows: normalized.rawRows,
        issueCount: normalized.issues.length
      },
      issues: normalized.issues,
      suggestions: suggestIndexes({
        dialect: explained.dialect,
        sql,
        plan: normalized,
        indexesByTable,
        durationMs: maxMs,
        sampleCount: samples.length
      }),
      slowQuery: samples.length
        ? { count: samples.length, maxMs, avgMs, lastSeen: samples[0]?.timestamp || '' }
        : null,
      analyzedAt
    };
  }

  /** 只取索引建议，供表详情/工具栏直接调用 */
  async getIndexSuggestions(connectionId: string, sql: string, databaseName?: string): Promise<any> {
    const result = await this.analyzeQueryPlan(connectionId, sql, databaseName);
    return {
      supported: result.supported,
      ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
      dialect: result.dialect,
      suggestions: result.suggestions,
      issues: result.issues
    };
  }

  /** 按脱敏 SQL 聚合的本进程慢查询归因 */
  getSlowQueryInsights(connectionId: string, limit = 20): any[] {
    if (!connectionId) throw new Error('Missing connection id');
    return aggregateSlowQueries(connectionId, Number(limit));
  }

  /** 资源指标：只取允许的只读指标，无权限/无等价物时逐项降级 */
  async getResourceMetrics(connectionId: string, databaseName?: string): Promise<any> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const type = String(dataSource.options.type || '');
    const info = getDialectInfo(type);
    const service = this.getDatabaseService(type);
    const dbName = databaseName || String((dataSource.options as any).database || '');
    const metric = (value: any, supported: boolean, reason?: string, reasonCode?: string) => ({
      value: supported ? value : null,
      supported,
      ...(supported ? {} : {
        reasonCode: reasonCode || 'METRIC_UNAVAILABLE',
        reason: reason || '当前数据库类型未提供该指标'
      })
    });
    const firstNumber = (rows: any, keys: string[]): number => {
      if (!Array.isArray(rows) || rows.length === 0) return 0;
      const row = rows[0] || {};
      for (const key of keys) {
        if (row[key] !== undefined && row[key] !== null) return Number(row[key]) || 0;
      }
      const values = Object.values(row);
      return Number(values[0]) || 0;
    };

    let databaseSizeBytes = metric(null, false, '数据库大小不可用', 'METRIC_DATABASE_SIZE_UNAVAILABLE');
    try {
      databaseSizeBytes = metric(Number(await service.getDatabaseSize(dataSource, dbName)) || 0, true);
    } catch (error: any) {
      databaseSizeBytes = metric(null, false, error?.message ? String(error.message).split('\n')[0] : String(error), 'METRIC_QUERY_FAILED');
    }

    let activeConnections = metric(null, false, '当前数据库类型未提供连接数指标', 'METRIC_ACTIVE_CONNECTIONS_UNSUPPORTED');
    try {
      let value: number | null = null;
      switch (info.kind) {
        case 'sqlite':
          // 嵌入式单进程连接，没有独立连接数视图；用 1 表示当前进程持有的连接。
          value = 1;
          break;
        case 'mysql': {
          const rows = await dataSource.query("SHOW STATUS LIKE 'Threads_connected'");
          const row = Array.isArray(rows) ? rows.find((item: any) => item?.Variable_name === 'Threads_connected') || rows[0] : null;
          value = row ? Number(row.Value ?? row.value ?? Object.values(row)[0]) || 0 : 0;
          break;
        }
        case 'postgres':
        case 'cockroachdb':
          value = firstNumber(await dataSource.query('SELECT COUNT(*) AS active FROM pg_stat_activity'), ['active']);
          break;
        case 'mssql':
          value = firstNumber(await dataSource.query('SELECT COUNT(*) AS active FROM sys.dm_exec_sessions'), ['active']);
          break;
        case 'oracle':
          value = firstNumber(await dataSource.query('SELECT COUNT(*) AS active FROM v$session'), ['active']);
          break;
        case 'clickhouse':
          value = firstNumber(await dataSource.query('SELECT COUNT() AS active FROM system.processes'), ['active']);
          break;
        case 'mongodb': {
          const nativeDb = (dataSource.driver as any)?.queryRunner?.databaseConnection?.db?.(dbName);
          if (!nativeDb) throw new Error('无法获取 MongoDB 原生数据库句柄');
          const status = await nativeDb.admin().serverStatus();
          value = Number(status?.connections?.current) || 0;
          break;
        }
      }
      if (value !== null) activeConnections = metric(value, true);
    } catch (error: any) {
      activeConnections = metric(null, false, error?.message ? String(error.message).split('\n')[0] : String(error), 'METRIC_QUERY_FAILED');
    }

    let tableCount = metric(null, false, '表数量不可用', 'METRIC_TABLE_COUNT_UNAVAILABLE');
    try {
      const tables = await service.getTables(dataSource, dbName);
      tableCount = metric(Array.isArray(tables) ? tables.length : 0, true);
    } catch (error: any) {
      tableCount = metric(null, false, error?.message ? String(error.message).split('\n')[0] : String(error), 'METRIC_QUERY_FAILED');
    }

    const insights = aggregateSlowQueries(connectionId, 5);
    const slowQueries = metric({
      sampleCount: insights.reduce((sum, item) => sum + item.count, 0),
      groups: insights.map((item) => ({
        sql: item.sql, count: item.count, p95Ms: item.p95Ms, maxMs: item.maxMs, totalMs: item.totalMs
      }))
    }, true);

    const unavailable = '该指标需要数据库侧系统视图或宿主进程采样，当前版本不采集；可用慢查询归因与连接数代替';
    return {
      dialect: info.kind,
      collectedAt: new Date().toISOString(),
      activeConnections,
      databaseSizeBytes,
      diskUsedBytes: databaseSizeBytes,
      tableCount,
      slowQueries,
      cpuPercent: metric(null, false, unavailable, 'METRIC_SYSTEM_VIEW_REQUIRED'),
      memoryUsedBytes: metric(null, false, unavailable, 'METRIC_SYSTEM_VIEW_REQUIRED'),
      networkBytesPerSec: metric(null, false, unavailable, 'METRIC_SYSTEM_VIEW_REQUIRED'),
      notes: ['指标来自当前服务进程可见的只读查询；不支持或未授权的项目会明确降级']
    };
  }

  /**
   * 导出表数据到 SQL 文件
   */
  async exportTableDataToSQL(connectionId: string, databaseName: string, tableName: string, options?: any): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.exportTableDataToSQL(dataSource, databaseName, tableName, options);
  }

  /**
   * 导出表数据到 CSV 文件
   */
  async exportTableDataToCSV(connectionId: string, databaseName: string, tableName: string, options?: any): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.exportTableDataToCSV(dataSource, databaseName, tableName, options);
  }

  /**
   * 导出表数据到 JSON 文件
   */
  async exportTableDataToJSON(connectionId: string, databaseName: string, tableName: string, options?: any): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.exportTableDataToJSON(dataSource, databaseName, tableName, options);
  }

  /**
   * 导出表数据到 Excel 文件
   */
  async exportTableDataToExcel(connectionId: string, databaseName: string, tableName: string, options?: any): Promise<string> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, databaseName);
    const databaseService = this.getDatabaseService(dataSource.options.type as string);
    return databaseService.exportTableDataToExcel(dataSource, databaseName, tableName, options);
  }

  /**
   * 获取数据库类型特定的配置
   */
  getDatabaseTypeSpecificConfig(type: string) {
    const service = this.getDatabaseService(type);
    return {
      type: service.getDatabaseType(),
      features: this.getDatabaseFeatures(type)
    };
  }

  /**
   * 获取数据库特性
   */
  private getDatabaseFeatures(type: string) {
    switch (type.toLowerCase()) {
      case 'mysql':
        return {
          supportSchemas: false,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true
        };
      case 'postgres':
      case 'postgresql':
        return {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportEnum: true
        };
      case 'sqlite':
        return {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: false,
          supportArrays: false
        };
      case 'oracle':
        return {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: false,
          supportArrays: false,
          supportSequences: true,
          supportSynonyms: true
        };
      case 'mssql':
      case 'sqlserver':
        return {
          supportSchemas: false,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: false,
          supportStoredProcedures: true
        };
      case 'cockroachdb':
      case 'cockroach':
        return {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportEnum: true,
          supportDistributed: true
        };
      case 'mongodb':
      case 'mongo':
        return {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: false,
          supportViews: false,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportDocuments: true,
          supportNoSQL: true
        };
      case 'sap':
      case 'sap-hana':
      case 'saphana':
        return {
          supportSchemas: true,
          supportProcedures: true,
          supportTriggers: true,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: false,
          supportInMemory: true,
          supportHighPerformance: true
        };
      case 'clickhouse':
      case 'click-house':
        return {
          supportSchemas: false,
          supportProcedures: false,
          supportTriggers: false,
          supportViews: true,
          supportFullTextSearch: true,
          supportJson: true,
          supportArrays: true,
          supportDistributed: true,
          supportHighPerformance: true
        };
      default:
        return {};
    }
  }

  /** 读取一侧的实际表结构（列 + 注释），供跨库 diff 使用 */
  private async loadCrossDbStructures(
    connectionId: string,
    database: string,
    requested: string[] | undefined,
    limit: number
  ): Promise<{ inputs: CrossDbTableInput[]; errors: string[]; truncated: boolean }> {
    const dataSource = await this.connectionService.getActiveConnection(connectionId, database);
    const service = this.getDatabaseService(String(dataSource.options.type || ''));
    const allTables = await service.getTables(dataSource, database);
    const wanted = Array.isArray(requested) && requested.length
      ? new Set(requested.map((name) => String(name).toLowerCase()))
      : null;
    const tables = (Array.isArray(allTables) ? allTables : [])
      .filter((table: any) => !wanted || wanted.has(String(table?.name || '').toLowerCase()))
      .slice(0, limit);
    const inputs: CrossDbTableInput[] = [];
    const errors: string[] = [];
    for (const table of tables) {
      const name = String(table?.name || '').trim();
      if (!name) continue;
      try {
        const columns = await service.getColumns(dataSource, database, name);
        inputs.push({
          name,
          ...(table?.comment ? { comment: String(table.comment) } : {}),
          columns: Array.isArray(columns) ? columns : []
        });
      } catch (error: any) {
        errors.push(`${name}: ${error?.message ? String(error.message).split('\n')[0] : String(error)}`);
      }
    }
    return { inputs, errors, truncated: (Array.isArray(allTables) ? allTables.length : 0) > limit };
  }

  /**
   * 跨库结构 diff：两侧都实时读取，DDL 按目标库方言生成。
   * 只计算不执行；执行必须重新走 executeCrossDbMigration 重新生成语句。
   */
  async previewCrossDbDiff(
    source: { connectionId: string; database: string },
    target: { connectionId: string; database: string },
    options: { tables?: string[]; limit?: number } = {}
  ): Promise<any> {
    if (!source?.connectionId || !source?.database || !target?.connectionId || !target?.database) {
      throw new Error('Missing parameters: source/target connectionId and database');
    }
    const limit = Math.max(1, Math.min(500, Number(options?.limit) || 200));
    const [sourceDs, targetDs] = await Promise.all([
      this.connectionService.getActiveConnection(source.connectionId, source.database),
      this.connectionService.getActiveConnection(target.connectionId, target.database)
    ]);
    const sourceKind = getDialectInfo(String(sourceDs.options.type || '')).kind as DialectKind;
    const targetKind = getDialectInfo(String(targetDs.options.type || '')).kind as DialectKind;
    const [sourceStructures, targetStructures] = await Promise.all([
      this.loadCrossDbStructures(source.connectionId, source.database, options?.tables, limit),
      this.loadCrossDbStructures(target.connectionId, target.database, options?.tables, limit)
    ]);

    const alterOptions = targetKind === 'oracle' ? { oracleSchema: target.database } : undefined;
    const comparisons = matchCrossDbTables(sourceStructures.inputs, targetStructures.inputs)
      .map((pair) => compareCrossDbTable(pair.source, pair.target, targetKind, {
        ...(alterOptions ? { alterOptions } : {})
      }));
    const tables = comparisons.map((item) => ({
      tableName: item.tableName,
      sourceName: item.sourceName,
      targetName: item.targetName,
      status: item.status,
      changeSet: item.changeSet,
      statements: item.statements,
      preview: item.statements.length ? item.statements.join(';\n') + ';' : '',
      ...(item.error ? { error: item.error } : {})
    }));

    return {
      source: { connectionId: source.connectionId, database: source.database, dialect: sourceKind },
      target: { connectionId: target.connectionId, database: target.database, dialect: targetKind },
      crossDialect: sourceKind !== targetKind,
      tables,
      summary: summarizeCrossDbDiff(comparisons),
      readErrors: [
        ...sourceStructures.errors.map((message) => `源库 ${message}`),
        ...targetStructures.errors.map((message) => `目标库 ${message}`)
      ],
      requestedTables: options?.tables || [],
      truncated: sourceStructures.truncated || targetStructures.truncated,
      collectedAt: new Date().toISOString()
    };
  }

  /**
   * 执行勾选的跨库迁移：只接收表名，语句全部由后端重新预览生成，杜绝前端注入任意 SQL。
   * 逐表事务，单表失败不影响其他表。
   */
  async executeCrossDbMigration(
    source: { connectionId: string; database: string },
    target: { connectionId: string; database: string },
    tables: string[],
    options: { limit?: number } = {}
  ): Promise<any> {
    if (!Array.isArray(tables) || tables.length === 0) throw new Error('Missing parameter: tables');
    const preview = await this.previewCrossDbDiff(source, target, {
      tables,
      limit: Math.max(tables.length, 10, Number(options?.limit) || 0)
    });
    const dataSource = await this.connectionService.getActiveConnection(target.connectionId, target.database);
    const service = this.getDatabaseService(String(dataSource.options.type || ''));
    const allowed = new Set(tables.map((name) => String(name).toLowerCase()));
    const results: any[] = [];

    for (const item of preview.tables) {
      if (!allowed.has(String(item.tableName || '').toLowerCase())) continue;
      if (item.error) {
        results.push({ table: item.tableName, ok: false, error: item.error });
        continue;
      }
      if (!item.statements.length) {
        results.push({ table: item.tableName, ok: true, skipped: true });
        continue;
      }
      try {
        await service.executeBatchQuery(dataSource, item.statements, { useTransaction: true });
        this.invalidateTableList(target.connectionId, target.database);
        results.push({ table: item.tableName, ok: true, statements: item.statements });
      } catch (error: any) {
        results.push({
          table: item.tableName,
          ok: false,
          error: error?.message ? String(error.message).split('\n')[0] : String(error)
        });
      }
    }

    const failed = results.filter((item) => !item.ok).length;
    return {
      target,
      results,
      succeeded: results.length - failed,
      failed,
      message: failed ? `${failed} 张表执行失败` : `已处理 ${results.length} 张表`
    };
  }
}