import { DataSource } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { getDataPath } from '../../utils/data-dir';
import type { DialectKind } from '../../core/dialect';
import {
  DatabaseEntity,
  TableEntity,
  ColumnEntity,
  IndexEntity,
  ForeignKeyEntity
} from '../../model/database.entity';
import { reportExportRows, addExportRows, startExportHeartbeat } from './export-progress';

/**
 * 数据库服务基础类
 * 提供所有数据库类型的通用操作
 */
export abstract class BaseDatabaseService {

  /**
   * 获取数据库类型
   */
  abstract getDatabaseType(): string;

  /**
   * 获取数据库列表 - 子类实现
   */
  abstract getDatabases(dataSource: DataSource): Promise<string[]>;

  /**
   * 获取表列表 - 子类实现
   */
  abstract getTables(dataSource: DataSource, database: string): Promise<TableEntity[]>;

  /**
   * 获取列信息 - 子类实现
   */
  abstract getColumns(dataSource: DataSource, database: string, table: string): Promise<ColumnEntity[]>;

  /**
   * 获取索引信息 - 子类实现
   */
  abstract getIndexes(dataSource: DataSource, database: string, table: string): Promise<IndexEntity[]>;

  /**
   * 获取外键信息 - 子类实现
   */
  abstract getForeignKeys(dataSource: DataSource, database: string, table: string): Promise<ForeignKeyEntity[]>;

  /**
   * 获取数据库大小 - 子类实现
   */
  abstract getDatabaseSize(dataSource: DataSource, database: string): Promise<number>;

  /**
   * 通用方法：获取数据库详细信息
   */
  async getDatabaseInfo(dataSource: DataSource, databaseName: string): Promise<DatabaseEntity> {
    const tables = await this.getTables(dataSource, databaseName);
    
    return {
      name: databaseName,
      tableCount: tables.length,
      size: await this.getDatabaseSize(dataSource, databaseName),
      tables
    };
  }

  /**
   * 通用方法：获取表详细信息
   */
  async getTableInfo(dataSource: DataSource, databaseName: string, tableName: string): Promise<TableEntity> {
    const tables = await this.getTables(dataSource, databaseName);
    const table = tables.find(t => t.name === tableName);
    
    if (!table) {
      throw new Error(`表 ${tableName} 不存在`);
    }

    // 获取列信息
    table.columns = await this.getColumns(dataSource, databaseName, tableName);
    
    // 获取索引信息
    table.indexes = await this.getIndexes(dataSource, databaseName, tableName);
    
    // 获取外键信息
    table.foreignKeys = await this.getForeignKeys(dataSource, databaseName, tableName);

    return table;
  }

  /**
   * 获取表结构（包含列信息）
   */
  async getTableStructure(dataSource: DataSource, databaseName: string, tableName: string): Promise<any> {
    const table = await this.getTableInfo(dataSource, databaseName, tableName);
    return {
      columns: table.columns,
      comment: table.comment
    };
  }

  /**
   * 生成同步分页读取用的稳定排序表达式。
   *
   * OFFSET 分页若无 ORDER BY，数据库不保证返回顺序——跨页可能重复/漏行。
   * 主键天然唯一且非空，是最稳定的排序键；无主键表退回全部普通列。
   * 标识符必须经方言 quoteIdentifier（PG/Oracle 大小写敏感、保留字、MSSQL 方括号）。
   * 大对象列不可排序，排除。
   */
  getSyncOrderBy(columns: ColumnEntity[] = []): string {
    const sortable = columns.filter((c) => {
      const t = String((c as any).type || '').toUpperCase();
      return !/TEXT|CLOB|BLOB|JSON|XML|IMAGE|GEOMETRY|BYTEA|LONGBLOB|MEDIUMBLOB|BINARY|VARBINARY|ARRAY/.test(t);
    });
    const pks = sortable.filter((c) => c.isPrimary);
    const names = (pks.length ? pks : sortable).map((c) => c.name).filter(Boolean);
    return names.map((n) => `${this.quoteIdentifier(n)} ASC`).join(', ');
  }

  /**
   * 方言是否支持在 INSERT 后追加「冲突处理」子句（跳过/覆盖重复键）。
   *
   * MySQL/PG/CRDB/SQLite 有标准的 ON DUPLICATE / ON CONFLICT 语法，可在共享层安全生成；
   * MSSQL/Oracle/SAP/ClickHouse/MongoDB 需要 MERGE / 引擎特定写法，批量 INSERT 无法用
   * 同一子句表达，统一返回 false——由调用方（syncTable）显式提示，避免 overrideExisting 静默失效。
   */
  supportsInsertConflict(kind: string): boolean {
    return kind === 'mysql' || kind === 'postgres' || kind === 'cockroachdb' || kind === 'sqlite';
  }

  /**
   * 生成追加到 `INSERT INTO ... VALUES (...)` 之后的冲突处理子句（含前导空格）。
   *
   * @param kind             目标方言
   * @param columns          本次插入的列名（裸名，方法内按方言引用）
   * @param primaryKey       目标表主键列名（裸名）
   * @param overrideExisting true=覆盖（upsert），false=跳过重复键
   * @param bindValues       占位符值数组；PG/CRDB 的 ON CONFLICT DO UPDATE 需要在 VALUES 之后追加参数
   * @returns { tail, extraValues } —— tail 拼到 SQL 末尾，extraValues 追加到绑定参数
   */
  buildInsertConflict(
    kind: string,
    columns: string[],
    primaryKey: string[],
    overrideExisting: boolean,
    bindValues: any[]
  ): { tail: string; extraValues: any[] } {
    const q = (n: string) => this.quoteIdentifier(n);
    const pk = (primaryKey || []).filter(Boolean);
    const k = kind as DialectKind;

    if (k === 'mysql') {
      // ON DUPLICATE KEY UPDATE 依赖表上的唯一键；无唯一键时退化为普通 INSERT（重复行照常插入）
      // 用 col=VALUES(col) 覆盖；no-op 用第一列自赋值，绝不写 INSERT IGNORE——后者会吞掉
      // 类型转换/非空约束等真实错误（M6），造成数据被静默改写。
      const assigns = overrideExisting
        ? columns.map((c) => `${q(c)} = VALUES(${q(c)})`).join(', ')
        : columns.length ? `${q(columns[0]!)} = ${q(columns[0]!)}` : '';
      return { tail: assigns ? ` ON DUPLICATE KEY UPDATE ${assigns}` : '', extraValues: [] };
    }

    if (k === 'postgres' || k === 'cockroachdb' || k === 'sqlite') {
      if (!overrideExisting) {
        // ON CONFLICT DO NOTHING 不带目标列：任何唯一键冲突都跳过，无需主键。
        // 注意它只忽略重复键，不吞类型/非空错误。
        return { tail: ' ON CONFLICT DO NOTHING', extraValues: [] };
      }
      // DO UPDATE 必须指定冲突目标（主键）；无主键时无法 upsert，退回普通 INSERT 并让调用方告警
      if (!pk.length) return { tail: '', extraValues: [] };
      const qPk = pk.map(q);
      // 覆盖时用 EXCLUDED.<col> 引用拟插入值，参数无需重复绑定
      const updates = columns
        .filter((c) => !pk.includes(c))
        .map((c) => `${q(c)} = EXCLUDED.${q(c)}`)
        .join(', ');
      // 全是被更新列都属于主键时，用第一列自赋值使语法合法（主键冲突时值相同）
      const assigns = updates || `${qPk[0]!} = ${qPk[0]!}`;
      return { tail: ` ON CONFLICT (${qPk.join(', ')}) DO UPDATE SET ${assigns}`, extraValues: [] };
    }

    // 其余方言不支持通用冲突子句
    void bindValues;
    return { tail: '', extraValues: [] };
  }

  /**
   * 通用方法：获取表数据
   */
  async getTableData(
    dataSource: DataSource, 
    databaseName: string, 
    tableName: string,
    page: number = 1,
    pageSize: number = 100,
    where?: string,
    orderBy?: string
  ): Promise<{ data: any[], total: number }> {
    // 构建查询
    let query = `SELECT * FROM ${this.quoteIdentifier(tableName)}`;
    
    if (where) {
      query += ` WHERE ${where}`;
    }
    
    query += this.buildOrderByClause(orderBy);

    const offset = (page - 1) * pageSize;
    query += ` ${this.buildPaginationClause(pageSize, offset)}`;

    // 执行数据查询
    const data = await dataSource.query(query);

    // 获取总数
    let countQuery = `SELECT COUNT(*) as total FROM ${this.quoteIdentifier(tableName)}`;
    if (where) {
      countQuery += ` WHERE ${where}`;
    }
    const countResult = await dataSource.query(countQuery);
    const total = countResult[0]?.total || 0;

    return { data, total };
  }

  /**
   * 分页子句（默认 LIMIT/OFFSET，适用于 MySQL/PG/SQLite/CRDB）。
   * MSSQL 等不支持该语法的方言需覆写（见 SQLServerService）。
   */
  protected buildPaginationClause(pageSize: number, offset: number): string {
    return `LIMIT ${pageSize} OFFSET ${offset}`;
  }

  /**
   * ORDER BY 子句。默认仅在有 orderBy 时输出；
   * MSSQL 的 OFFSET/FETCH 语法强制要求 ORDER BY，故其覆写为"无排序时补一个空排序"。
   */
  protected buildOrderByClause(orderBy?: string): string {
    return orderBy ? ` ORDER BY ${orderBy}` : '';
  }

  /**
   * 判断一条语句是否含可执行 SQL（剔除行注释与块注释后的剩余内容）。
   * 用于跳过 DDL 生成器输出的纯注释行，避免 better-sqlite3 等驱动 prepare() 报错。
   */
  protected hasExecutableSql(statement: string): boolean {
    let out = '';
    let i = 0;
    const n = statement.length;
    while (i < n) {
      const ch = statement[i];
      const next = statement[i + 1];
      // 字符串字面量内的内容原样保留：避免把 '...--...' 里的 -- 当成注释
      if (ch === "'") {
        out += ch;
        i++;
        while (i < n) {
          out += statement[i];
          if (statement[i] === "'") {
            // Oracle/标准 SQL 的转义是成对单引号 ''，不是反斜杠
            if (statement[i + 1] === "'") { out += statement[i + 1]; i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      // 块注释
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(statement[i] === '*' && statement[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      // 行注释（到行尾）
      if (ch === '-' && next === '-') {
        while (i < n && statement[i] !== '\n') i++;
        continue;
      }
      out += ch;
      i++;
    }
    return out.trim().length > 0;
  }

  /**
   * 通用方法：执行SQL查询
   */
  async executeQuery(dataSource: DataSource, sql: string): Promise<any> {
    try {
      const result = await dataSource.query(sql);
      return result;
    } catch (error) {
      console.error('SQL执行失败:', error);
      throw error;
    }
  }

  /**
   * 批量执行SQL查询（支持多条语句）
   */
  async executeBatchQuery(
    dataSource: DataSource, 
    sqlStatements: string[], 
    options?: {
      batchSize?: number;  // 每批执行的语句数量
      useTransaction?: boolean;  // 是否使用事务
      continueOnError?: boolean;  // 错误时是否继续执行
    }
  ): Promise<{ success: number; failed: number; errors: any[] }> {
    const {
      batchSize = 100,
      useTransaction = true,
      continueOnError = false
    } = options || {};

    let success = 0;
    let failed = 0;
    const errors: any[] = [];

    // 过滤"纯注释/空白"语句：DDL 生成器会输出形如 `-- 说明` 的注释行作为独立语句，
    // better-sqlite3 对这类无实际 SQL 的字符串 prepare() 会抛 "contains no statements"。
    const statements = sqlStatements.filter((s) => this.hasExecutableSql(s));

    // 分批处理SQL语句
    for (let i = 0; i < statements.length; i += batchSize) {
      const batch = statements.slice(i, i + batchSize);
      
      try {
        // ClickHouse 等非事务型连接（自定义 connection 对象）不实现 transaction()；
        // 此时降级为逐条顺序执行，避免 "dataSource.transaction is not a function" 让整个 DDL 批次失败。
        const canUseTransaction =
          useTransaction && typeof (dataSource as any).transaction === 'function';
        if (canUseTransaction) {
          // 使用事务执行批次
          await dataSource.transaction(async (manager) => {
            for (const statement of batch) {
              try {
                await manager.query(statement);
                success++;
              } catch (error) {
                failed++;
                errors.push({ statement, error: error instanceof Error ? error.message : String(error) });
                if (!continueOnError) {
                  throw error;
                }
              }
            }
          });
        } else {
          // 非事务执行批次
          for (const statement of batch) {
            try {
              await dataSource.query(statement);
              success++;
            } catch (error) {
              failed++;
              errors.push({ statement, error: error instanceof Error ? error.message : String(error) });
              if (!continueOnError) {
                throw error;
              }
            }
          }
        }
      } catch (batchError) {
        console.error(`批次执行失败 (${i}-${i + batchSize}):`, batchError);
        if (!continueOnError) {
          throw new Error(`批次执行失败: ${batchError instanceof Error ? batchError.message : String(batchError)}`);
        }
      }
    }

    return { success, failed, errors };
  }

  /**
   * 执行文件中的SQL（支持大文件）
   */
  async executeSqlFile(
    dataSource: DataSource, 
    filePath: string, 
    options?: {
      batchSize?: number;
      useTransaction?: boolean;
      continueOnError?: boolean;
    }
  ): Promise<{ success: number; failed: number; errors: any[] }> {
    const fs = require('fs');
    const sqlContent = fs.readFileSync(filePath, 'utf8');
    
    // 分割SQL语句
    const sqlStatements = sqlContent
      .split(';')
      .map(statement => statement.trim())
      .filter(statement => statement.length > 0);
    
    return this.executeBatchQuery(dataSource, sqlStatements, options);
  }

  /**
   * 通用方法：测试连接
   */
  async testConnection(dataSource: DataSource): Promise<boolean> {
    try {
      await dataSource.query('SELECT 1');
      return true;
    } catch (error) {
      //this.ctx.logger.error('数据库连接测试失败:', error);
      console.error(error);
      return false;
    }
  }

  /**
   * 通用方法：给标识符加引号
   */
  public quoteIdentifier(identifier: string): string {
    return `"${identifier}"`;
  }

  /**
   * 通用方法：构建分页查询
   */
  protected buildPaginationQuery(baseQuery: string, page: number, pageSize: number): string {
    const offset = (page - 1) * pageSize;
    return `${baseQuery} LIMIT ${pageSize} OFFSET ${offset}`;
  }

  /**
   * 通用方法：构建计数查询
   */
  protected buildCountQuery(baseQuery: string): string {
    return `SELECT COUNT(*) as total FROM (${baseQuery}) as count_query`;
  }

  /**
   * 获取视图列表 - 子类实现（如果支持）
   */
  async getViews(dataSource: DataSource, database: string): Promise<any[]> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持视图`);
  }

  /**
   * 获取视图定义 - 子类实现（如果支持）
   */
  async getViewDefinition(dataSource: DataSource, database: string, viewName: string): Promise<string> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持视图`);
  }

  /**
   * 获取存储过程列表 - 子类实现（如果支持）
   */
  async getProcedures(dataSource: DataSource, database: string): Promise<any[]> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持存储过程`);
  }

  /**
   * 获取存储过程定义 - 子类实现（如果支持）
   */
  async getProcedureDefinition(dataSource: DataSource, database: string, procedureName: string): Promise<string> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持存储过程`);
  }

  /**
   * 导出数据库架构 - 子类实现
   */
  abstract exportSchema(dataSource: DataSource, database: string): Promise<string>;

  /**
   * 查看数据库日志 - 子类实现（如果支持）
   */
  abstract viewLogs(dataSource: DataSource, database?: string, limit?: number): Promise<any[]>;

  /**
   * 创建数据库 - 子类实现（如果支持）
   */
  async createDatabase(dataSource: DataSource, databaseName: string, options?: any): Promise<void> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持创建数据库`);
  }

  /**
   * 删除数据库 - 子类实现（如果支持）
   */
  async dropDatabase(dataSource: DataSource, databaseName: string): Promise<void> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持删除数据库`);
  }

  /**
   * 备份数据库 - 子类实现（如果支持）
   */
  async backupDatabase(dataSource: DataSource, databaseName: string, options?: any): Promise<string> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持备份数据库`);
  }

  /**
   * 恢复数据库 - 子类实现（如果支持）
   */
  async restoreDatabase(dataSource: DataSource, databaseName: string, filePath: string, options?: any): Promise<void> {
    // 默认实现，子类可以重写
    throw new Error(`数据库类型 ${this.getDatabaseType()} 不支持恢复数据库`);
  }

  /**
   * 方言批次循环统一通过该入口上报进度；没有 jobId 时只保留原有控制台日志。
   * accumulate=true 时 rows 表示「本批实际行数」，按增量累加（方言传 data.length），
   * 避免沿用 OFFSET 累加导致最后一批行数虚高。
   */
  protected reportExportProgress(
    options: any,
    rows: number,
    label?: string,
    phase = 'scanning',
    accumulate = false
  ): void {
    if (label) console.log(label);
    if (accumulate) addExportRows(options?.jobId, rows, phase);
    else reportExportRows(options?.jobId, rows, phase);
  }

  /** 统一校验导出批次大小，避免非法字符串被拼进 SQL 或绕过分批保护。 */
  protected getBatchSize(options: any): number {
    const value = parseInt(String(options?.batchSize ?? ''), 10);
    if (!Number.isFinite(value)) return 10000;
    return Math.min(100000, Math.max(1, value));
  }

  /** Excel sheet 名清洗：ExcelJS 不允许 : \ / ? * [ ]，且长度上限 31。 */
  protected getSheetName(tableName: string): string {
    const cleaned = String(tableName || 'sheet').replace(/[:\\/?*[\]]/g, '_').slice(0, 31);
    return cleaned || 'sheet';
  }

  /**
   * 通用 XLSX 写入：由子类提供方言自己的分批查询，避免再退化为 CSV。
   * 使用 ExcelJS 流式 WorkbookWriter，逐批写盘并提交，不在内存里保留全量行。
   */
  protected async writeTableDataToExcel(
    dataSource: DataSource,
    databaseName: string,
    tableName: string,
    options: any,
    fetchBatch: (offset: number, batchSize: number) => Promise<any[]>
  ): Promise<string> {
    const exportPath = typeof options?.path === 'string' && options.path ? options.path : getDataPath('exports');
    if (!fs.existsSync(exportPath)) {
      fs.mkdirSync(exportPath, { recursive: true });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const exportFile = path.join(exportPath, `${tableName}_data_${timestamp}.xlsx`);

    const rawColumns = await this.getColumns(dataSource, databaseName, tableName);
    const columns = Array.isArray(rawColumns) ? rawColumns : [];
    const columnNames = columns
      .map((column) => column?.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0);

    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: exportFile,
      useStyles: false,
      useSharedStrings: false
    });
    const worksheet = workbook.addWorksheet(this.getSheetName(tableName));
    worksheet.columns = columnNames.map((name) => ({ header: name, key: name }));

    const batchSize = this.getBatchSize(options);
    let offset = 0;
    let written = 0;

    while (true) {
      const data = await fetchBatch(offset, batchSize);
      if (!Array.isArray(data) || data.length === 0) {
        break;
      }
      for (const row of data) {
        worksheet.addRow(row ?? {});
      }
      // ExcelJS 流式工作表一旦 commit 就会把内部 _rows 置空并禁止继续 addRow，
      // 因此不能在每批结束时提交；统一由下方 workbook.commit() 一次性写出。
      written += data.length;
      offset += batchSize;
      this.reportExportProgress(options, data.length, `${this.getDatabaseType()}导出Excel进度: ${tableName} - 已处理 ${written} 行`, 'scanning', true);
    }

    this.reportExportProgress(options, written, `${this.getDatabaseType()}导出Excel文件写入中: ${tableName}`, 'writing');
    const stopHeartbeat = startExportHeartbeat(options?.jobId, 'writing');
    try {
      await workbook.commit();
    } finally {
      stopHeartbeat();
    }

    return exportFile;
  }

  /**
   * 导出表数据到 SQL 文件 - 子类实现
   */
  abstract exportTableDataToSQL(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string>;

  /**
   * 导出表数据到 CSV 文件 - 子类实现
   */
  abstract exportTableDataToCSV(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string>;

  /**
   * 导出表数据到 JSON 文件 - 子类实现
   */
  abstract exportTableDataToJSON(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string>;

  /**
   * 导出表数据到 Excel 文件 - 子类实现
   */
  abstract exportTableDataToExcel(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string>;

  /**
   * 批量插入数据 - 子类实现
   */
  abstract bulkInsert(
    dataSource: DataSource, databaseName: string, tableName: string, data: any[],
    overrideExisting?: boolean, primaryKey?: string[]
  ): Promise<void>;

  /**
   * 插入单条数据 - 子类实现
   */
  abstract insertData(
    dataSource: DataSource, databaseName: string, tableName: string, data: any,
    overrideExisting?: boolean, primaryKey?: string[]
  ): Promise<void>;

  /**
   * 删除表 - 子类实现
   */
  abstract dropTable(dataSource: DataSource, databaseName: string, tableName: string): Promise<void>;

  /**
   * 创建表 - 子类实现
   */
  abstract createTable(dataSource: DataSource, databaseName: string, table: any): Promise<void>;

  // ---------------------------------------------------------------- 文档级操作（document 模式）
  // 仅文档型数据库（MongoDB）有意义：关系型走上面的 SQL/DDL 路径。
  // 基类默认"不支持"，由 MongoDBService 覆写；调用方须先按 dataModelOf(type) 分流。

  /**
   * 按文档主键更新文档（关系型不支持）
   */
  async updateDocument(
    _dataSource: DataSource, _databaseName: string, _tableName: string, _docId: any, _document: any
  ): Promise<void> {
    throw new Error('该数据库类型不支持文档级更新');
  }

  /**
   * 按文档主键删除文档（关系型不支持）
   */
  async deleteDocument(
    _dataSource: DataSource, _databaseName: string, _tableName: string, _docId: any
  ): Promise<void> {
    throw new Error('该数据库类型不支持文档级删除');
  }

  /**
   * 插入单个文档并返回主键（关系型不支持）
   */
  async insertDocument(
    _dataSource: DataSource, _databaseName: string, _tableName: string, _document: any
  ): Promise<{ insertedId: any }> {
    throw new Error('该数据库类型不支持文档级插入');
  }

  /**
   * 清空集合但保留集合本身（关系型不支持）
   */
  async truncateCollection(
    _dataSource: DataSource, _databaseName: string, _tableName: string
  ): Promise<number> {
    throw new Error('该数据库类型不支持清空集合');
  }

  /**
   * 创建索引（文档型由 MongoDBService 覆写；关系型暂未提供统一实现）
   */
  async createIndex(
    _dataSource: DataSource, _databaseName: string, _tableName: string,
    _keys: Record<string, any>, _options?: any
  ): Promise<string> {
    throw new Error('该数据库类型不支持创建索引');
  }

  /**
   * 删除索引（文档型由 MongoDBService 覆写）
   */
  async dropIndex(
    _dataSource: DataSource, _databaseName: string, _tableName: string, _indexName: string
  ): Promise<void> {
    throw new Error('该数据库类型不支持删除索引');
  }

  /**
   * 聚合管道（文档型由 MongoDBService 覆写）
   */
  async aggregate(
    _dataSource: DataSource, _databaseName: string, _tableName: string, _pipeline: any[]
  ): Promise<any[]> {
    throw new Error('该数据库类型不支持聚合管道');
  }

  /**
   * 执行查询 - 通用方法
   */
  async query(dataSource: DataSource, queryOptions: { sql: string; params?: any[] }): Promise<any[]> {
    const { sql, params = [] } = queryOptions;
    return dataSource.query(sql, params);
  }
}