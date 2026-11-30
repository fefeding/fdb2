import { DataSource } from 'typeorm';
import { BaseDatabaseService } from './base.service';
import { 
  DatabaseEntity, 
  TableEntity, 
  ColumnEntity, 
  IndexEntity, 
  ForeignKeyEntity 
} from '../../model/database.entity';
import * as fs from 'fs';
import * as path from 'path';
import { getDataPath } from '../../utils/data-dir';
import { canonicalizeTableEntity } from '../../core/schema/canonical';
import { emitCreateDdl } from '../../core/schema/ddl-emitter';

/**
 * CockroachDB数据库服务实现
 * CockroachDB 是一个兼容 PostgreSQL 的分布式 SQL 数据库
 */
export class CockroachDBService extends BaseDatabaseService {

  getDatabaseType() {
    return 'cockroachdb';
  }

  /**
   * 获取CockroachDB数据库列表
   * 注意：CockroachDB 兼容 PostgreSQL 协议，但没有 information_schema.databases，
   * 数据库列表须查 pg_database。
   */
  async getDatabases(dataSource: DataSource): Promise<string[]> {
    const result = await dataSource.query(`
      SELECT
        datname as name
      FROM
        pg_database
      WHERE
        datname NOT IN ('system', 'postgres')
      ORDER BY
        datname
    `);
    return result.map((row: any) => row.name);
  }

  /**
   * 获取CockroachDB表列表
   * 注意：CockroachDB 的 information_schema.tables 没有 oid 列（与 PG 不同），
   * 且 table_schema 是 'public' 而非数据库名。改为直接查 pg_class（relkind='r' 为普通表），
   * 连接已定位到目标数据库，无需再按库名过滤。
   */
  async getTables(dataSource: DataSource, database: string): Promise<TableEntity[]> {
    // CockroachDB 两个坑（实测 v24.1）：
    // 1) obj_description(c.oid) 会返回一条无关描述（"Calculates the number of rows."），
    //    表注释必须走 pg_description JOIN pg_class（classoid='pg_class'）才是正确值；
    // 2) pg_class.reltuples 恒为 NULL，行数在 crdb_internal.table_row_statistics（按 table_id）。
    const result = await dataSource.query(`
      SELECT
        c.relname as name,
        'table' as type,
        c.oid as "oid",
        (SELECT COUNT(*) FROM pg_attribute a
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) as "columnCount",
        d.description as comment
      FROM
        pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_description d ON d.objoid = c.oid AND d.classoid = 'pg_class'::regclass
      WHERE
        c.relkind = 'r'
        AND n.nspname NOT IN ('information_schema', 'pg_catalog', 'system', 'crdb_internal', 'pg_extension')
        -- CRDB 启用 spatial 后会在 public 下自动建 PostGIS 兼容元数据表，属于系统表，不展示
        AND c.relname NOT IN ('geography_columns', 'geometry_columns', 'spatial_ref_sys')
      ORDER BY
        c.relname
    `);

    // 行数统计单独查：不同 CRDB 版本 table_row_statistics 列名/可用性不同，失败不影响列表
    const rowCountMap: Record<string, number> = {};
    try {
      const stats = await dataSource.query(
        `SELECT table_id, estimated_row_count FROM crdb_internal.table_row_statistics WHERE estimated_row_count IS NOT NULL`
      );
      (stats || []).forEach((r: any) => {
        if (r.table_id != null && r.estimated_row_count != null) {
          rowCountMap[String(r.table_id)] = Number(r.estimated_row_count);
        }
      });
    } catch { /* 老版本无此虚拟表：保持无行数 */ }

    return result.map((row: any) => ({
      name: row.name,
      type: row.type,
      comment: row.comment || '',
      rowCount: rowCountMap[String(row.oid)],
      dataSize: undefined,
      indexSize: undefined,
      // pg 驱动把 bigint / COUNT 返回为字符串
      columnCount: row.columnCount != null ? Number(row.columnCount) : undefined
    }));
  }

  /**
   * 获取CockroachDB列信息
   */
  async getColumns(dataSource: DataSource, database: string, table: string): Promise<ColumnEntity[]> {
    const result = await dataSource.query(`
      SELECT 
        column_name as name,
        data_type as type,
        is_nullable as nullable,
        column_default as defaultValue,
        CASE 
          WHEN column_name IN (
            SELECT column_name 
            FROM information_schema.key_column_usage 
            WHERE table_name = $1 
              AND constraint_name LIKE '%_pkey'
          ) THEN true
          ELSE false
        END as "isPrimary",
        CASE 
          WHEN column_default LIKE '%nextval%' OR is_identity = 'YES'
          THEN true
          ELSE false
        END as "isAutoIncrement"
      FROM 
        information_schema.columns
      WHERE 
        table_name = $1
      ORDER BY 
        ordinal_position
    `, [table]);
    
    return result.map((row: any) => ({
      name: row.name,
      type: row.type,
      nullable: row.nullable === 'YES',
      defaultValue: row.defaultValue,
      isPrimary: row.isPrimary === true,
      isAutoIncrement: row.isAutoIncrement === true
    }));
  }

  /**
   * 获取CockroachDB索引信息
   */
  async getIndexes(dataSource: DataSource, database: string, table: string): Promise<IndexEntity[]> {
    const result = await dataSource.query(`
      SELECT 
        i.relname as name,
        CASE 
          WHEN ix.indisunique THEN 'UNIQUE'
          ELSE 'INDEX'
        END as type,
        array_agg(a.attname ORDER BY array_position(ix.indkey, a.attnum)) as columns,
        ix.indisunique as unique
      FROM 
        pg_index ix
        JOIN pg_class t ON t.oid = ix.indrelid
        JOIN pg_class i ON i.oid = ix.indexrelid
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
      WHERE 
        t.relname = $1
      GROUP BY 
        i.relname, ix.indisunique
      ORDER BY 
        i.relname
    `, [table]);
    
    return result.map((row: any) => ({
      name: row.name,
      type: row.type,
      columns: this.parsePgArray(row.columns),
      unique: row.unique
    }));
  }

  /**
   * 解析 pg 驱动返回的数组字符串（形如 "{a,b}" 或 "{a}"）为 JS 数组
   */
  private parsePgArray(value: any): string[] {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    const s = value.trim();
    if (!s || s === '{}') return [];
    return s.replace(/^\{|\}$/g, '').split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
  }

  /**
   * 获取CockroachDB外键信息
   */
  async getForeignKeys(dataSource: DataSource, database: string, table: string): Promise<ForeignKeyEntity[]> {
    const result = await dataSource.query(`
      SELECT 
        tc.constraint_name as name,
        kcu.column_name as column,
        ccu.table_name as referencedTable,
        ccu.column_name as referencedColumn,
        rc.update_rule as onUpdate,
        rc.delete_rule as onDelete
      FROM 
        information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu 
          ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        JOIN information_schema.constraint_column_usage ccu 
          ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
        JOIN information_schema.referential_constraints rc 
          ON rc.constraint_name = tc.constraint_name
      WHERE 
        tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_name = $1
      ORDER BY 
        tc.constraint_name
    `, [table]);
    
    return result.map((row: any) => ({
      name: row.name,
      column: row.column,
      referencedTable: row.referencedTable,
      referencedColumn: row.referencedColumn,
      onDelete: row.onDelete || 'NO ACTION',
      onUpdate: row.onUpdate || 'NO ACTION'
    }));
  }

  /**
   * 获取CockroachDB数据库大小
   */
  async getDatabaseSize(dataSource: DataSource, database: string): Promise<number> {
    try {
      const result = await dataSource.query(`
        SELECT 
          pg_database_size(datname) as size
        FROM 
          pg_database
        WHERE 
          datname = $1
      `, [database]);
      return result[0]?.size || 0;
    } catch (error) {
      return 0;
    }
  }

  /**
   * 获取CockroachDB视图列表
   */
  async getViews(dataSource: DataSource, database: string): Promise<any[]> {
    const result = await dataSource.query(`
      SELECT 
        table_name as name,
        view_definition as definition
      FROM 
        information_schema.views
      ORDER BY 
        table_name
    `);
    
    return result.map((row: any) => ({
      name: row.name,
      comment: '',
      schemaName: database,
      definition: row.definition
    }));
  }

  /**
   * 获取CockroachDB视图定义
   */
  async getViewDefinition(dataSource: DataSource, database: string, viewName: string): Promise<string> {
    const result = await dataSource.query(`
      SELECT 
        view_definition as definition
      FROM 
        information_schema.views
      WHERE 
        table_name = $1
    `, [viewName]);
    return result[0]?.definition || '';
  }

  /**
   * 获取CockroachDB存储过程列表
   */
  async getProcedures(dataSource: DataSource, database: string): Promise<any[]> {
    const result = await dataSource.query(`
      SELECT 
        p.proname as name,
        pg_get_userbyid(p.proowner) as owner,
        pg_get_functiondef(p.oid) as definition
      FROM 
        pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE 
        n.nspname NOT IN ('information_schema', 'pg_catalog', 'system')
        AND p.prokind = 'f'
      ORDER BY 
        p.proname
    `);
    
    return result.map((row: any) => ({
      name: row.name,
      owner: row.owner,
      definition: row.definition
    }));
  }

  /**
   * 获取CockroachDB存储过程定义
   */
  async getProcedureDefinition(dataSource: DataSource, database: string, procedureName: string): Promise<string> {
    const result = await dataSource.query(`
      SELECT 
        pg_get_functiondef(p.oid) as definition
      FROM 
        pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE 
        n.nspname NOT IN ('information_schema', 'pg_catalog', 'system')
        AND p.proname = $1
    `, [procedureName]);
    return result[0]?.definition || '';
  }

  /**
   * 创建CockroachDB数据库
   */
  async createDatabase(dataSource: DataSource, databaseName: string, options?: any): Promise<void> {
    await dataSource.query(`CREATE DATABASE ${this.quoteIdentifier(databaseName)}`);
  }

  /**
   * 删除CockroachDB数据库
   */
  async dropDatabase(dataSource: DataSource, databaseName: string): Promise<void> {
    await dataSource.query(`DROP DATABASE IF EXISTS ${this.quoteIdentifier(databaseName)}`);
  }

  /**
   * 导出数据库架构
   */
  async exportSchema(dataSource: DataSource, databaseName: string): Promise<string> {
    const tables = await this.getTables(dataSource, databaseName);
    let schemaSql = `-- CockroachDB数据库架构导出 - ${databaseName}\n`;
    schemaSql += `-- 导出时间: ${new Date().toISOString()}\n\n`;

    for (const table of tables) {
      const columns = await this.getColumns(dataSource, databaseName, table.name);
      const indexes = await this.getIndexes(dataSource, databaseName, table.name);
      const foreignKeys = await this.getForeignKeys(dataSource, databaseName, table.name);

      schemaSql += `-- 表结构: ${table.name}\n`;
      schemaSql += `CREATE TABLE IF NOT EXISTS ${this.quoteIdentifier(table.name)} (\n`;
      
      const columnDefinitions = columns.map(column => {
        let definition = `  ${this.quoteIdentifier(column.name)} ${column.type}`;
        if (!column.nullable)
          definition += ' NOT NULL';
        if (column.defaultValue !== undefined) {
          const upperDefault = column.defaultValue.toString().toUpperCase();
          if (upperDefault === 'CURRENT_TIMESTAMP' || upperDefault === 'NOW()' || upperDefault === 'CURRENT_DATE') {
            definition += ` DEFAULT ${upperDefault}`;
          } else {
            definition += ` DEFAULT ${column.defaultValue === null ? 'NULL' : `'${column.defaultValue}'`}`;
          }
        }
        if (column.isPrimary)
          definition += ' PRIMARY KEY';
        return definition;
      });
      
      schemaSql += columnDefinitions.join(',\n');
      schemaSql += '\n);\n\n';

      for (const index of indexes) {
        if (index.type === 'PRIMARY' || index.name.toUpperCase() === 'PRIMARY')
          continue;
        schemaSql += `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${this.quoteIdentifier(index.name)} ON ${this.quoteIdentifier(table.name)} (${index.columns.map(col => this.quoteIdentifier(col)).join(', ')});\n`;
      }
      
      if (indexes.length > 0)
        schemaSql += '\n';

      for (const foreignKey of foreignKeys) {
        schemaSql += `ALTER TABLE ${this.quoteIdentifier(table.name)} ADD CONSTRAINT ${this.quoteIdentifier(foreignKey.name)} FOREIGN KEY (${this.quoteIdentifier(foreignKey.column)}) REFERENCES ${this.quoteIdentifier(foreignKey.referencedTable)} (${this.quoteIdentifier(foreignKey.referencedColumn)})${foreignKey.onDelete ? ` ON DELETE ${foreignKey.onDelete}` : ''}${foreignKey.onUpdate ? ` ON UPDATE ${foreignKey.onUpdate}` : ''};\n`;
      }
      
      if (foreignKeys.length > 0)
        schemaSql += '\n';
    }

    return schemaSql;
  }

  /**
   * 查看CockroachDB日志
   */
  async viewLogs(dataSource: DataSource, database?: string, limit: number = 100): Promise<any[]> {
    try {
      const result = await dataSource.query(`
        SELECT 
          log_time,
          user_name,
          database_name,
          error_severity,
          message
        FROM 
          crdb_internal.statement_statistics
        ORDER BY 
          log_time DESC
        LIMIT $1
      `, [limit]);
      return result;
    } catch (error) {
      return [{ message: 'CockroachDB日志功能有限，请使用 SHOW CLUSTER SETTINGS 查看配置' }];
    }
  }

  /**
   * 备份CockroachDB数据库
   */
  async backupDatabase(dataSource: DataSource, databaseName: string, options?: any): Promise<string> {
    try {
      const backupPath = options?.path || getDataPath('backups');
      if (!fs.existsSync(backupPath)) {
        fs.mkdirSync(backupPath, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupFile = path.join(backupPath, `${databaseName}_${timestamp}.sql`);

      const schema = await this.exportSchema(dataSource, databaseName);
      fs.writeFileSync(backupFile, schema, 'utf8');

      return `备份成功：${backupFile}`;
    } catch (error) {
      console.error('CockroachDB备份失败:', error);
      throw new Error(`备份失败: ${error.message}`);
    }
  }

  /**
   * 恢复CockroachDB数据库
   */
  async restoreDatabase(dataSource: DataSource, databaseName: string, filePath: string, options?: any): Promise<void> {
    try {
      const sqlContent = fs.readFileSync(filePath, 'utf8');
      await this.executeSqlFile(dataSource, filePath);
    } catch (error) {
      console.error('CockroachDB恢复失败:', error);
      throw new Error(`恢复失败: ${error.message}`);
    }
  }

  /**
   * 导出表数据到 SQL 文件
   */
  async exportTableDataToSQL(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string> {
    try {
      const exportPath = options?.path || getDataPath('exports');
      if (!fs.existsSync(exportPath)) {
        fs.mkdirSync(exportPath, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const exportFile = path.join(exportPath, `${tableName}_data_${timestamp}.sql`);

      const columns = await this.getColumns(dataSource, databaseName, tableName);
      const columnNames = columns.map(column => column.name);

      const header = `-- 表数据导出 - ${tableName}\n` +
        `-- 导出时间: ${new Date().toISOString()}\n\n`;
      fs.writeFileSync(exportFile, header, 'utf8');

      const batchSize = this.getBatchSize(options);
      let offset = 0;
      let hasMoreData = true;

      while (hasMoreData) {
        const query = `SELECT * FROM ${this.quoteIdentifier(tableName)} LIMIT ${batchSize} OFFSET ${offset}`;
        const data = await dataSource.query(query);

        if (data.length === 0) {
          hasMoreData = false;
          break;
        }

        let batchSql = '';
        data.forEach((row) => {
          const values = columnNames.map(column => {
            const value = row[column];
            if (value === null || value === undefined) {
              return 'NULL';
            } else if (typeof value === 'string') {
              return `'${value.replace(/'/g, "''")}'`;
            } else if (typeof value === 'boolean') {
              return value ? 'true' : 'false';
            } else if (value instanceof Date) {
              return `'${value.toISOString()}'`;
            } else if (typeof value === 'object') {
              try {
                const stringValue = JSON.stringify(value);
                return `'${stringValue.replace(/'/g, "''")}'`;
              } catch {
                return `'${String(value).replace(/'/g, "''")}'`;
              }
            } else {
              return String(value);
            }
          });
          batchSql += `INSERT INTO ${this.quoteIdentifier(tableName)} (${columnNames.map(col => this.quoteIdentifier(col)).join(', ')}) VALUES (${values.join(', ')});\n`;
        });

        fs.appendFileSync(exportFile, batchSql, 'utf8');
        offset += batchSize;
        this.reportExportProgress(options, data.length, `CockroachDB导出表数据进度: ${tableName} - 本批 ${data.length} 行`, 'scanning', true);
      }

      return exportFile;
    } catch (error) {
      console.error('CockroachDB导出表数据失败:', error);
      throw new Error(`导出表数据失败: ${error.message}`);
    }
  }

  /**
   * 导出表数据到 CSV 文件
   */
  async exportTableDataToCSV(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string> {
    try {
      const exportPath = options?.path || getDataPath('exports');
      if (!fs.existsSync(exportPath)) {
        fs.mkdirSync(exportPath, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const exportFile = path.join(exportPath, `${tableName}_data_${timestamp}.csv`);

      const columns = await this.getColumns(dataSource, databaseName, tableName);
      const columnNames = columns.map(column => column.name);

      const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
      fs.writeFileSync(exportFile, bom);
      fs.appendFileSync(exportFile, columnNames.map(name => `"${name}"`).join(',') + '\n', 'utf8');

      const batchSize = this.getBatchSize(options);
      let offset = 0;
      let hasMoreData = true;

      while (hasMoreData) {
        const query = `SELECT * FROM ${this.quoteIdentifier(tableName)} LIMIT ${batchSize} OFFSET ${offset}`;
        const data = await dataSource.query(query);

        if (data.length === 0) {
          hasMoreData = false;
          break;
        }

        let batchCsv = '';
        data.forEach((row) => {
          const values = columnNames.map(column => {
            const value = row[column];
            if (value === null || value === undefined) {
              return '';
            } else if (typeof value === 'string') {
              return `"${value.replace(/"/g, '""')}"`;
            } else if (value instanceof Date) {
              return `"${value.toISOString()}"`;
            } else if (typeof value === 'object' && value !== null) {
              try {
                return `"${JSON.stringify(value).replace(/"/g, '""')}"`;
              } catch {
                return `"${String(value).replace(/"/g, '""')}"`;
              }
            } else {
              return String(value);
            }
          });
          batchCsv += values.join(',') + '\n';
        });

        fs.appendFileSync(exportFile, batchCsv, 'utf8');
        offset += batchSize;
        this.reportExportProgress(options, data.length, `CockroachDB导出表数据到CSV进度: ${tableName} - 本批 ${data.length} 行`, 'scanning', true);
      }

      return exportFile;
    } catch (error) {
      console.error('CockroachDB导出表数据到CSV失败:', error);
      throw new Error(`导出表数据到CSV失败: ${error.message}`);
    }
  }

  /**
   * 导出表数据到 JSON 文件
   */
  async exportTableDataToJSON(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string> {
    try {
      const exportPath = options?.path || getDataPath('exports');
      if (!fs.existsSync(exportPath)) {
        fs.mkdirSync(exportPath, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const exportFile = path.join(exportPath, `${tableName}_data_${timestamp}.json`);

      const batchSize = this.getBatchSize(options);
      let offset = 0;
      let hasMoreData = true;
      let allData: any[] = [];

      while (hasMoreData) {
        const query = `SELECT * FROM ${this.quoteIdentifier(tableName)} LIMIT ${batchSize} OFFSET ${offset}`;
        const data = await dataSource.query(query);

        if (data.length === 0) {
          hasMoreData = false;
          break;
        }

        allData = allData.concat(data);
        offset += batchSize;
        this.reportExportProgress(options, data.length, `CockroachDB导出表数据到JSON进度: ${tableName} - 本批 ${data.length} 行`, 'scanning', true);
      }

      fs.writeFileSync(exportFile, JSON.stringify(allData, null, 2), 'utf8');
      return exportFile;
    } catch (error) {
      console.error('CockroachDB导出表数据到JSON失败:', error);
      throw new Error(`导出表数据到JSON失败: ${error.message}`);
    }
  }

  /**
   * 导出表数据到 Excel 文件
   */
  async exportTableDataToExcel(dataSource: DataSource, databaseName: string, tableName: string, options?: any): Promise<string> {
    try {
      return await this.writeTableDataToExcel(dataSource, databaseName, tableName, options, async (offset, batchSize) => {
        const query = `SELECT * FROM ${this.quoteIdentifier(tableName)} LIMIT ${batchSize} OFFSET ${offset}`;
        return await dataSource.query(query);
      });
    } catch (error: any) {
      console.error('CockroachDB导出表数据到Excel失败:', error);
      throw new Error(`导出表数据到Excel失败: ${error.message}`);
    }
  }

  /**
   * CockroachDB使用双引号作为标识符
   */
  public quoteIdentifier(identifier: string): string {
    return `"${identifier}"`;
  }


  /**
   * 批量插入数据
   */
  async bulkInsert(dataSource: DataSource, databaseName: string, tableName: string, data: any[]): Promise<void> {
    if (data.length === 0) return;

    const columns = Object.keys(data[0]);
    const placeholders = data.map((_, index) => 
      `(${columns.map((_, colIndex) => `$${index * columns.length + colIndex + 1}`).join(', ')})`
    ).join(', ');

    const values = data.flatMap(row => 
      columns.map(column => row[column])
    );

    const sql = `INSERT INTO "${tableName}" (${columns.map(col => `"${col}"`).join(', ')}) VALUES ${placeholders}`;
    
    await dataSource.query(sql, values);
  }

  /**
   * 插入单条数据
   */
  async insertData(dataSource: DataSource, databaseName: string, tableName: string, data: any): Promise<void> {
    const columns = Object.keys(data);
    const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
    const values = columns.map(column => data[column]);

    const sql = `INSERT INTO "${tableName}" (${columns.map(col => `"${col}"`).join(', ')}) VALUES (${placeholders})`;
    
    await dataSource.query(sql, values);
  }

  /**
   * 删除表
   */
  async dropTable(dataSource: DataSource, databaseName: string, tableName: string): Promise<void> {
    const sql = `DROP TABLE IF EXISTS "${tableName}"`;
    await dataSource.query(sql);
  }

  /**
   * 创建表
   */
  async createTable(dataSource: DataSource, databaseName: string, table: any): Promise<void> {
    const { name, columns, comment } = table;

    // 统一走 emitCreateDdl：前端建表 / SQLite 重建 / syncTable 建表共用同一渲染出口。
    // 顺带修复旧实现的既有缺陷：PG/CRDB 的 `int SERIAL` 与内联 COMMENT（语法错误）、
    // SQLite 丢失主键、默认值假值兜底与一律加引号等。
    const canonical = canonicalizeTableEntity({
      name,
      comment: comment ?? '',
      columns: columns ?? []
    });
    const statements = emitCreateDdl('cockroachdb', canonical, { mssqlDatabase: databaseName });
    await this.executeBatchQuery(dataSource, statements, { useTransaction: true });
  }
}
