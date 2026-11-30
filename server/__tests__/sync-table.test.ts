import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DatabaseService,
  normalizeSyncRowForRelational,
  normalizeSyncRowsForRelational
} from '../service/database/database.service';
import { handleDatabaseRoutes } from '../index';
import { convertRowsForTarget } from '../core/schema/sync-value-mapper';
import { ClickHouseConnection } from '../service/database/clickhouse-connection';
import { MySQLService } from '../service/database/mysql.service';
import { PostgreSQLService } from '../service/database/postgres.service';
import { CockroachDBService } from '../service/database/cockroachdb.service';
import { SQLiteService } from '../service/database/sqlite.service';
import { SQLServerService } from '../service/database/mssql.service';
import { MongoDBService } from '../service/database/mongodb.service';

function fakeDialect(overrides: Record<string, any> = {}): any {
  return {
    getDatabaseType: () => 'postgresql',
    getSyncOrderBy: vi.fn(() => '"id" ASC'),
    supportsInsertConflict: vi.fn(() => true),
    getTableStructure: vi.fn(async () => ({ columns: [{ name: 'id' }, { name: 'name' }], comment: '源表' })),
    // 数据阶段按目标列类型转换值（convertRowsForTarget）需要回读目标表列
    getColumns: vi.fn(async () => [
      { name: 'id', type: 'integer', nullable: false, isPrimary: true },
      { name: 'name', type: 'varchar(255)', nullable: true }
    ]),
    getTables: vi.fn(async () => []),
    dropTable: vi.fn(async () => {}),
    createTable: vi.fn(async () => {}),
    getTableData: vi.fn(async (_ds: any, _db: string, _table: string, page: number) => ({
      data: page <= 2 ? [{ id: page }] : []
    })),
    bulkInsert: vi.fn(async () => {}),
    insertData: vi.fn(async () => {}),
    ...overrides
  };
}

function makeService(source: any, target: any, temporaryTarget?: any) {
  const service = new DatabaseService();
  const sourceDs = { options: { type: 'mysql' } } as any;
  const targetDs = temporaryTarget || ({ options: { type: 'postgresql' } } as any);
  const getActiveConnection = vi.fn(async (id: string) => (id === 'src' ? sourceDs : targetDs));
  const createTemporaryConnection = vi.fn(async () => temporaryTarget);
  service.connectionService = { getActiveConnection, createTemporaryConnection } as any;
  service.getDatabaseService = vi.fn((type: string) => (type === 'mysql' ? source : target)) as any;
  return { service, sourceDs, targetDs, getActiveConnection, createTemporaryConnection };
}

function config(overrides: Record<string, any> = {}): any {
  const defaults = {
    source: { database: 'srcdb', tableName: 'users' },
    target: { connectionId: 'tgt', database: 'tgtdb', tableName: 'users_copy' },
    options: {
      syncStructure: false,
      syncData: false,
      bulkInsert: false,
      dropIfExists: false,
      overrideExisting: false
    }
  };
  return {
    ...defaults,
    ...overrides,
    options: { ...defaults.options, ...(overrides.options || {}) }
  };
}

describe('getSyncOrderBy：分页稳定排序', () => {
  const cols = [
    { name: 'id', type: 'int', isPrimary: true },
    { name: 'tenant_id', type: 'int', isPrimary: true },
    { name: 'payload', type: 'text', isPrimary: false },
    { name: 'title', type: 'varchar(100)', isPrimary: false }
  ] as any;

  it('主键优先、排除大对象列、按方言引用标识符', () => {
    expect(new MySQLService().getSyncOrderBy(cols)).toBe('`id` ASC, `tenant_id` ASC');
    expect(new SQLServerService().getSyncOrderBy(cols)).toBe('[id] ASC, [tenant_id] ASC');
  });

  it('无主键表回退到全部可排序列（排除 TEXT/BLOB）', () => {
    expect(new MySQLService().getSyncOrderBy(cols.map((c: any) => ({ ...c, isPrimary: false })))).toBe('`id` ASC, `tenant_id` ASC, `title` ASC');
  });

  it('MongoDB 输出可解析的 JSON sort，默认 _id', () => {
    expect(new MongoDBService().getSyncOrderBy(cols)).toBe('{"id":1,"tenant_id":1}');
    expect(new MongoDBService().getSyncOrderBy([])).toBe('{"_id":1}');
  });
});

describe('buildInsertConflict：跨库 upsert / 跳过重复键', () => {
  const cols = ['id', 'name', 'age'];
  const pk = ['id'];

  it('MySQL：覆盖用 ON DUPLICATE KEY UPDATE，不覆盖用自赋值 no-op（不再 INSERT IGNORE 吞错）', () => {
    const svc = new MySQLService();
    expect(svc.buildInsertConflict('mysql', cols, pk, true, []).tail).toBe(
      ' ON DUPLICATE KEY UPDATE `id` = VALUES(`id`), `name` = VALUES(`name`), `age` = VALUES(`age`)'
    );
    expect(svc.buildInsertConflict('mysql', cols, pk, false, []).tail).toBe(
      ' ON DUPLICATE KEY UPDATE `id` = `id`'
    );
  });

  it('PG/CRDB：覆盖用 EXCLUDED（主键冲突时更新非键列），跳过用 DO NOTHING', () => {
    const pg = new PostgreSQLService();
    expect(pg.buildInsertConflict('postgres', cols, pk, true, []).tail).toBe(
      ' ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name", "age" = EXCLUDED."age"'
    );
    expect(pg.buildInsertConflict('postgres', cols, pk, false, []).tail).toBe(' ON CONFLICT DO NOTHING');
    expect(new CockroachDBService().buildInsertConflict('cockroachdb', cols, pk, false, []).tail).toBe(' ON CONFLICT DO NOTHING');
  });

  it('SQLite：同样支持 ON CONFLICT，且无主键时跳过仍可用 DO NOTHING、覆盖不生成非法子句', () => {
    const svc = new SQLiteService();
    expect(svc.buildInsertConflict('sqlite', cols, pk, false, []).tail).toBe(' ON CONFLICT DO NOTHING');
    expect(svc.buildInsertConflict('sqlite', cols, [], true, []).tail).toBe('');
  });

  it('能力声明：MSSQL/Oracle/SAP/ClickHouse/MongoDB 不支持通用冲突子句', () => {
    const svc = new MySQLService();
    for (const k of ['mssql', 'oracle', 'sap', 'clickhouse', 'mongodb']) {
      expect(svc.supportsInsertConflict(k)).toBe(false);
      expect(svc.buildInsertConflict(k, cols, pk, true, []).tail).toBe('');
    }
    expect(svc.supportsInsertConflict('mysql')).toBe(true);
  });
});

describe('跨库时间值：时区与精度', () => {
  const date = new Date('2024-01-01T00:00:00.123Z');

  it('Date 对象作为时间列值时原样透传（不被 toISOString 改写为 UTC 字符串）', () => {
    const out = convertRowsForTarget(
      [{ created_at: date }],
      { targetKind: 'mysql', targetColumns: [{ name: 'created_at', baseType: 'DATETIME', nullable: true } as any] }
    );
    expect(out.rows[0]!.created_at).toBe(date);
  });

  it('PG 多词时间类型 timestamp without time zone 归一：零日期 → NULL', () => {
    const out = convertRowsForTarget(
      [{ created_at: '0000-00-00 00:00:00' }],
      { targetKind: 'postgres', targetColumns: [{ name: 'created_at', baseType: 'timestamp without time zone', nullable: true } as any] }
    );
    expect(out.rows[0]!.created_at).toBeNull();
  });

  it('ClickHouse DateTime64 类型纳入时间分类（Date 不被当普通 object 处理）', () => {
    const out = convertRowsForTarget(
      [{ created_at: date }],
      { targetKind: 'clickhouse', targetColumns: [{ name: 'created_at', baseType: 'DATETIME64', nullable: true } as any] }
    );
    expect(out.rows[0]!.created_at).toBe(date);
  });

  it('ClickHouse 字面量保留绝对时刻与毫秒，不再 toISOString().slice(0,19)', () => {
    const lit = ClickHouseConnection.escapeLiteral(date);
    expect(lit).toBe(`toDateTime64(${date.getTime() / 1000}, 3)`);
    expect(lit).not.toMatch(/'2024-/); // 不再输出被 UTC 化的墙上时间字符串
  });

  it('MySQL insertData/bulkInsert 把 Date 原样绑定给驱动，不 JSON.stringify 成 UTC 串', async () => {
    const query = vi.fn(async (_sql?: string, _params?: any[]) => []);
    const ds = { query } as any;
    const svc = new MySQLService();
    await svc.insertData(ds, 'db', 't', { created_at: date });
    expect(query.mock.calls[0]![1]).toEqual([date]);
    await svc.bulkInsert(ds, 'db', 't', [{ created_at: date }]);
    expect(query.mock.calls[1]![1]).toEqual([date]);
  });
});

describe('syncTable - 行数据规整', () => {
  it('标量原样保留，ObjectId 转字符串，嵌套值转 JSON，Buffer/Date 保留', () => {
    const date = new Date('2026-01-01T00:00:00.000Z');
    const buffer = Buffer.from('abc');
    const row = normalizeSyncRowForRelational({
      s: 'text',
      n: 1,
      b: true,
      big: 10n,
      nil: null,
      undef: undefined,
      oid: { toHexString: () => '507f1f77bcf86cd799439011', toString: () => '507f1f77bcf86cd799439011' },
      bson: { _bsontype: 'ObjectId', toString: () => 'bson-id' },
      nested: { a: 1 },
      arr: [1, 2],
      date,
      buffer
    });

    expect(row).toMatchObject({ s: 'text', n: 1, b: true, big: 10n, nil: null, undef: null });
    expect(row.oid).toBe('507f1f77bcf86cd799439011');
    expect(row.bson).toBe('bson-id');
    expect(row.nested).toBe('{"a":1}');
    expect(row.arr).toBe('[1,2]');
    expect(row.date).toBe(date);
    expect(row.buffer).toBe(buffer);
  });

  it('整批按字段并集补齐，缺失字段填 null', () => {
    expect(normalizeSyncRowsForRelational([{ a: 1 }, { b: 2 }, { a: 3, c: null }])).toEqual([
      { a: 1, b: null, c: null },
      { a: null, b: 2, c: null },
      { a: 3, b: null, c: null }
    ]);
  });

  it('非数组与非对象输入不会产生字段', () => {
    expect(normalizeSyncRowsForRelational(null as any)).toEqual([]);
    expect(normalizeSyncRowForRelational([1, 2])).toEqual({});
    expect(normalizeSyncRowForRelational('str')).toEqual({});
  });
});

describe('syncTable - 编排流程', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('目标表不存在时按源表结构与注释建表', async () => {
    const source = fakeDialect();
    const target = fakeDialect();
    const { service, sourceDs, targetDs } = makeService(source, target);

    const result = await service.syncTable(
      'src',
      config({ options: { syncStructure: true, syncData: false } })
    );

    expect(source.getTableStructure).toHaveBeenCalledWith(sourceDs, 'srcdb', 'users');
    expect(target.getTables).toHaveBeenCalledWith(targetDs, 'tgtdb');
    expect(target.dropTable).not.toHaveBeenCalled();
    expect(target.createTable).toHaveBeenCalledWith(targetDs, 'tgtdb', {
      name: 'users_copy',
      columns: [{ name: 'id' }, { name: 'name' }],
      comment: '源表'
    });
    expect(result.tables[0]).toMatchObject({ tableName: 'users', structureSynced: true, dataSynced: false });
  });

  it('目标表已存在且未开启 dropIfExists 时跳过建表', async () => {
    const target = fakeDialect({ getTables: vi.fn(async () => [{ name: 'users_copy' }]) });
    const { service } = makeService(fakeDialect(), target);

    const result = await service.syncTable('src', config({ options: { syncStructure: true } }));

    expect(target.dropTable).not.toHaveBeenCalled();
    expect(target.createTable).not.toHaveBeenCalled();
    expect(result.tables[0].structureSynced).toBe(false);
    expect(result.tables[0].messages).toContain('目标表已存在，跳过表结构同步');
  });

  it('Oracle 数据字典返回大写表名时按方言语义识别为已存在，不会重复建表（ORA-00955）', async () => {
    const target = fakeDialect({
      getDatabaseType: () => 'oracle',
      getTables: vi.fn(async () => [{ name: 'USERS_COPY' }])
    });
    const { service } = makeService(fakeDialect(), target);

    const result = await service.syncTable('src', config({ options: { syncStructure: true } }));

    expect(target.dropTable).not.toHaveBeenCalled();
    expect(target.createTable).not.toHaveBeenCalled();
    expect(result.tables[0].messages).toContain('目标表已存在，跳过表结构同步');
  });

  it('ClickHouse 严格区分大小写，大写表名不算同名，仍按配置建表', async () => {
    const target = fakeDialect({
      getDatabaseType: () => 'clickhouse',
      getTables: vi.fn(async () => [{ name: 'USERS_COPY' }])
    });
    const { service, targetDs } = makeService(fakeDialect(), target);

    await service.syncTable('src', config({ options: { syncStructure: true } }));

    expect(target.createTable).toHaveBeenCalledWith(targetDs, 'tgtdb', expect.objectContaining({ name: 'users_copy' }));
  });

  it('目标表已存在且开启 dropIfExists 时先删后建', async () => {
    const target = fakeDialect({ getTables: vi.fn(async () => [{ name: 'users_copy' }]) });
    const { service, targetDs } = makeService(fakeDialect(), target);

    await service.syncTable('src', config({ options: { syncStructure: true, dropIfExists: true } }));

    expect(target.dropTable).toHaveBeenCalledWith(targetDs, 'tgtdb', 'users_copy');
    expect(target.createTable).toHaveBeenCalledTimes(1);
  });

  it('分批读取数据直到空页，批量写入并统计行数', async () => {
    const source = fakeDialect({
      getTableData: vi.fn(async (_ds: any, _db: string, _table: string, page: number) => ({
        data: page <= 2 ? [{ id: page, nested: { v: page } }] : []
      }))
    });
    const target = fakeDialect();
    const { service, sourceDs, targetDs } = makeService(source, target);

    const result = await service.syncTable('src', config({ options: { syncData: true, bulkInsert: true } }));

    expect(source.getTableData).toHaveBeenCalledTimes(3);
    expect(source.getTableData).toHaveBeenNthCalledWith(1, sourceDs, 'srcdb', 'users', 1, 1000, undefined, '"id" ASC');
    expect(source.getTableData).toHaveBeenNthCalledWith(3, sourceDs, 'srcdb', 'users', 3, 1000, undefined, '"id" ASC');
    expect(target.bulkInsert).toHaveBeenCalledTimes(2);
    // 目标表（mock getColumns）只有 id/name，源行多出的 nested 列被跳过并写入 messages
    expect(target.bulkInsert).toHaveBeenNthCalledWith(1, targetDs, 'tgtdb', 'users_copy', [{ id: 1 }], false, ['id']);
    expect(result.tables[0]).toMatchObject({ dataSynced: true, rowsSynced: 2 });
    expect(result.tables[0].messages.join('\n')).toContain('nested');
  });

  it('目标列信息读不到（getColumns 返回空）时按源值原样透传，不会把整行清空', async () => {
    const source = fakeDialect({
      getTableData: vi.fn(async (_ds: any, _db: string, _t: string, page: number) => ({
        data: page === 1 ? [{ id: 1, nested: { v: 1 } }] : []
      }))
    });
    const target = fakeDialect({ getColumns: vi.fn(async () => []) });
    const { service } = makeService(source, target);

    const result = await service.syncTable('src', config({ options: { syncData: true, bulkInsert: true } }));

    expect(target.bulkInsert).toHaveBeenCalledWith(
      expect.anything(), 'tgtdb', 'users_copy', [{ id: 1, nested: '{"v":1}' }], false, []
    );
    expect(result.tables[0]).toMatchObject({ dataSynced: true, rowsSynced: 1 });
  });

  it('有事务能力的目标源：写入在事务内执行，抛错时事务收到 rejection（整页回滚）', async () => {
    const source = fakeDialect({
      getTableData: vi.fn(async (_ds: any, _db: string, _t: string, page: number) => ({
        data: page === 1 ? [{ id: 1 }] : []
      }))
    });
    const target = fakeDialect();
    const { service, targetDs } = makeService(source, target);
    const manager = { marker: 'tx-manager' };
    const transaction = vi.fn(async (fn: (m: any) => Promise<void>) => {
      try { await fn(manager); } catch (e) { throw e; }
    });
    (targetDs as any).transaction = transaction;

    await service.syncTable('src', config({ options: { syncData: true, bulkInsert: true } }));

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(target.bulkInsert).toHaveBeenCalledWith(manager, 'tgtdb', 'users_copy', [{ id: 1 }], false, ['id']);
  });

  it('事务中写入失败：错误向上抛出，不做「部分成功」报告', async () => {
    const source = fakeDialect({
      getTableData: vi.fn(async (_ds: any, _db: string, _t: string, page: number) => ({
        data: page === 1 ? [{ id: 1 }] : []
      }))
    });
    const target = fakeDialect({ bulkInsert: vi.fn(async () => { throw new Error('insert boom'); }) });
    const { service, targetDs } = makeService(source, target);
    const manager = { marker: 'tx-manager' };
    const transaction = vi.fn(async (fn: (m: any) => Promise<void>) => {
      try { await fn(manager); } catch (e) { throw e; }
    });
    (targetDs as any).transaction = transaction;

    await expect(service.syncTable('src', config({ options: { syncData: true, bulkInsert: true } })))
      .rejects.toThrow('insert boom');
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('未开启 bulkInsert 时逐行 insertData', async () => {
    const source = fakeDialect({
      getTableData: vi.fn(async (_ds: any, _db: string, _table: string, page: number) => ({
        data: page === 1 ? [{ id: 1 }, { id: 2 }] : []
      }))
    });
    const target = fakeDialect();
    const { service, targetDs } = makeService(source, target);

    await service.syncTable('src', config({ options: { syncData: true, bulkInsert: false, overrideExisting: true } }));

    expect(target.insertData).toHaveBeenCalledTimes(2);
    expect(target.insertData).toHaveBeenNthCalledWith(1, targetDs, 'tgtdb', 'users_copy', { id: 1 }, true, ['id']);
    expect(target.insertData).toHaveBeenNthCalledWith(2, targetDs, 'tgtdb', 'users_copy', { id: 2 }, true, ['id']);
    expect(target.bulkInsert).not.toHaveBeenCalled();
  });

  it('目标为 MongoDB 时保留原始文档结构，不做关系型规整', async () => {
    const document = { id: 1, nested: { a: 1 } };
    const source = fakeDialect({
      getTableData: vi.fn(async (_ds: any, _db: string, _table: string, page: number) => ({
        data: page === 1 ? [document] : []
      }))
    });
    const target = fakeDialect({ getDatabaseType: () => 'mongodb' });
    const { service } = makeService(source, target);

    await service.syncTable('src', config({ options: { syncData: true, bulkInsert: true } }));

    expect(target.bulkInsert).toHaveBeenCalledWith(expect.anything(), 'tgtdb', 'users_copy', [document], false, []);
  });

  it('手动配置目标时创建临时连接，且失败后仍销毁', async () => {
    const target = fakeDialect({ bulkInsert: vi.fn(async () => { throw new Error('insert boom'); }) });
    const tempDs = { options: { type: 'postgresql' }, destroy: vi.fn(async () => {}) } as any;
    const { service, createTemporaryConnection } = makeService(fakeDialect(), target, tempDs);
    const targetConfig = config({
      target: { dbType: 'postgresql', host: 'h', port: 5432, username: 'u', password: 'p', database: 'tgtdb' },
      options: { syncData: true, bulkInsert: true }
    });

    await expect(service.syncTable('src', targetConfig)).rejects.toThrow('insert boom');

    expect(createTemporaryConnection).toHaveBeenCalledWith({
      type: 'postgresql', host: 'h', port: 5432, username: 'u', password: 'p', database: 'tgtdb'
    });
    expect(tempDs.destroy).toHaveBeenCalledTimes(1);
  });

  it('使用已配置连接时不创建临时连接', async () => {
    const { service, createTemporaryConnection } = makeService(fakeDialect(), fakeDialect());

    await service.syncTable('src', config({ options: {} }));

    expect(createTemporaryConnection).not.toHaveBeenCalled();
  });
});

describe('syncTable - 路由校验', () => {
  it('缺少 id 或 syncConfig 时拒绝', async () => {
    await expect(handleDatabaseRoutes('/api/database/syncTable', {})).rejects.toThrow('Missing parameters');
    await expect(handleDatabaseRoutes('/api/database/syncTable', { id: 'src' })).rejects.toThrow('Missing parameters');
  });
});
