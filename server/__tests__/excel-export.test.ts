import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MySQLService } from '../service/database/mysql.service';
import { PostgreSQLService } from '../service/database/postgres.service';
import { SQLiteService } from '../service/database/sqlite.service';
import { SQLServerService } from '../service/database/mssql.service';
import { OracleService } from '../service/database/oracle.service';
import { ClickHouseService } from '../service/database/clickhouse.service';
import { CockroachDBService } from '../service/database/cockroachdb.service';
import { SAPHANADatabaseService } from '../service/database/sap.service';
import { MongoDBService } from '../service/database/mongodb.service';

const ExcelJS = require('exceljs');

describe('exportTableDataToExcel', () => {
  let exportDir: string;
  const column = (name: string, type: string) => ({
    name, type, nullable: true, isPrimary: false, isAutoIncrement: false
  });

  beforeEach(() => {
    exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-excel-export-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(exportDir, { recursive: true, force: true });
  });

  const cases: Array<[string, () => any]> = [
    ['MySQL', () => new MySQLService()],
    ['PostgreSQL', () => new PostgreSQLService()],
    ['SQLite', () => new SQLiteService()],
    ['SQL Server', () => new SQLServerService()],
    ['Oracle', () => new OracleService()],
    ['ClickHouse', () => new ClickHouseService()],
    ['CockroachDB', () => new CockroachDBService()],
    ['SAP HANA', () => new SAPHANADatabaseService()]
  ];

  for (const [label, createService] of cases) {
    it(`${label} 导出真正的 xlsx 文件而不是 CSV`, async () => {
      const service = createService();
      vi.spyOn(service, 'getColumns').mockResolvedValue([
        { name: 'id', type: 'int' },
        { name: 'name', type: 'varchar(50)' }
      ]);

      let calls = 0;
      const dataSource = {
        query: vi.fn(async () => {
          calls += 1;
          return calls === 1 ? [{ id: 1, name: 'Ada' }] : [];
        })
      };

      const file = await service.exportTableDataToExcel(dataSource, 'demo', 'users', { path: exportDir });

      expect(file.endsWith('.xlsx')).toBe(true);
      expect(fs.existsSync(file)).toBe(true);

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(file);
      const sheet = workbook.getWorksheet('users');
      expect(sheet).toBeTruthy();
      expect(sheet!.getCell('A1').value).toBe('id');
      expect(sheet!.getCell('B1').value).toBe('name');
      expect(sheet!.getCell('A2').value).toBe(1);
      expect(sheet!.getCell('B2').value).toBe('Ada');
      expect(dataSource.query).toHaveBeenCalledTimes(2);
    });
  }

  it('Oracle 分页导出的外层只投影真实列，不暴露 RNUM', async () => {
    const service = new OracleService();
    vi.spyOn(service, 'getColumns').mockResolvedValue([
      column('id', 'number'),
      column('name', 'varchar2')
    ]);

    const queries: string[] = [];
    const dataSource: any = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return queries.length === 1 ? [{ id: 1, name: 'Ada', rnum: 99 }] : [];
      })
    };

    const file = await service.exportTableDataToExcel(dataSource, 'demo', 'users', { path: exportDir });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const sheet = workbook.getWorksheet('users');

    expect(queries[0]).toContain('SELECT "ID", "NAME" FROM');
    expect(sheet?.getCell('C1').value).toBeNull();
  });

  it('MongoDB 空集合 CSV 保留表头，且游标被关闭', async () => {
    const service = new MongoDBService();
    vi.spyOn(service, 'getColumns').mockResolvedValue([column('id', 'objectId')]);
    const close = vi.fn(async () => undefined);
    const cursor = { next: vi.fn(async () => null), close };
    const dataSource: any = {
      driver: {
        queryRunner: {
          databaseConnection: {
            db: () => ({ collection: () => ({ find: () => ({ batchSize: () => cursor }) }) })
          }
        }
      }
    };

    const file = await service.exportTableDataToCSV(dataSource, 'demo', 'empty', { path: exportDir });
    expect(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).toBe('"id"\n');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('MongoDB 游标读取异常时也会关闭游标', async () => {
    const service = new MongoDBService();
    vi.spyOn(service, 'getColumns').mockResolvedValue([column('id', 'objectId')]);
    const close = vi.fn(async () => undefined);
    const cursor = { next: vi.fn(async () => { throw new Error('cursor failed'); }), close };
    const dataSource: any = {
      driver: {
        queryRunner: {
          databaseConnection: {
            db: () => ({ collection: () => ({ find: () => ({ batchSize: () => cursor }) }) })
          }
        }
      }
    };

    await expect(service.exportTableDataToExcel(dataSource, 'demo', 'broken', { path: exportDir }))
      .rejects.toThrow('cursor failed');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('列信息或批次数据为 null 时导出不会抛异常', async () => {
    const service = new MySQLService();
    vi.spyOn(service, 'getColumns').mockResolvedValue(null as any);
    const dataSource: any = { query: vi.fn(async () => null) };

    const file = await service.exportTableDataToExcel(dataSource, 'demo', 'users', { path: exportDir });
    expect(fs.existsSync(file)).toBe(true);
    expect(file.endsWith('.xlsx')).toBe(true);
  });

  it('多批次导出（超过一批）不会因提前 commit 而失败', async () => {
    const service = new MySQLService();
    vi.spyOn(service, 'getColumns').mockResolvedValue([column('id', 'int')]);
    let calls = 0;
    const dataSource: any = {
      query: vi.fn(async () => {
        calls += 1;
        if (calls === 1) return Array.from({ length: 10000 }, (_, i) => ({ id: i }));
        if (calls === 2) return [{ id: 10000 }, { id: 10001 }];
        return [];
      })
    };

    const file = await service.exportTableDataToExcel(dataSource, 'demo', 'users', { path: exportDir });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const sheet = workbook.getWorksheet('users');

    expect(calls).toBe(3);
    expect(sheet?.rowCount).toBe(10003); // 10000 + 2 行数据 + 1 行表头
  });
});
