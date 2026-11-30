import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ClickHouseService } from '../service/database/clickhouse.service';
import { SQLiteService } from '../service/database/sqlite.service';
import { DatabaseService } from '../service/database/database.service';
import { ConnectionService } from '../service/connection.service';
import { handleDatabaseRoutes, statementTableRefs } from '../index';

function splitSql(sql: string): string[] {
  return (ClickHouseService as any).splitSqlStatements(sql);
}

describe('备份恢复 - ClickHouse SQL 语句切分', () => {
  it('按分号切分并丢弃空语句', () => {
    expect(splitSql('CREATE TABLE t (id UInt8);  INSERT INTO t VALUES (1); ;')).toEqual([
      'CREATE TABLE t (id UInt8)',
      'INSERT INTO t VALUES (1)'
    ]);
  });

  it('单引号、双引号与反引号中的分号不切分', () => {
    expect(splitSql(`SELECT 'a;b'; SELECT "c;d"; SELECT \`e;f\`;`)).toEqual([
      `SELECT 'a;b'`,
      'SELECT "c;d"',
      'SELECT `e;f`'
    ]);
  });

  it('行注释中的分号不切分', () => {
    expect(splitSql('SELECT 1 -- note;\nFROM t;')).toEqual(['SELECT 1 -- note;\nFROM t']);
  });

  it('块注释中的分号不切分', () => {
    const statements = splitSql('SELECT 1 /* c; */ FROM t;');
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('c;');
    expect(statements[0]).toContain('FROM t');
  });

  it('单引号内反斜杠转义的引号不会提前结束字符串', () => {
    expect(splitSql(`SELECT 'it\\'s;ok'; SELECT 2;`)).toEqual([`SELECT 'it\\'s;ok'`, 'SELECT 2']);
  });

  it('末尾无分号仍产出语句，纯空白输入不产出语句', () => {
    expect(splitSql('SELECT 1')).toEqual(['SELECT 1']);
    expect(splitSql(' ; ; ')).toEqual([]);
  });
});

describe('备份恢复 - SQLite 文件备份与恢复', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-backup-'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('使用源文件名清洗后的名称，忽略可能带绝对路径的 databaseName', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
    const dbPath = path.join(tempDir, 'my app.db');
    fs.writeFileSync(dbPath, 'sqlite-data');

    const result = await new SQLiteService().backupDatabase(
      { options: { database: dbPath } } as any,
      '/etc/passwd',
      { path: path.join(tempDir, 'backups') }
    );

    const expectedFile = path.join(tempDir, 'backups', 'my_app_2026-01-02T03-04-05-000Z.db');
    expect(result).toBe(`备份成功：${expectedFile}`);
    expect(fs.readFileSync(expectedFile, 'utf8')).toBe('sqlite-data');
  });

  it('缺少数据库文件路径时拒绝', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      new SQLiteService().backupDatabase({ options: {} } as any, 'db', { path: tempDir })
    ).rejects.toThrow('备份失败: SQLite数据库文件路径未找到');
  });

  it('恢复时把备份文件复制回原数据库路径', async () => {
    const dbPath = path.join(tempDir, 'app.db');
    fs.writeFileSync(dbPath, 'old');
    const backupFile = path.join(tempDir, 'backup.db');
    fs.writeFileSync(backupFile, 'new');

    await new SQLiteService().restoreDatabase({ options: { database: dbPath } } as any, 'ignored', backupFile);

    expect(fs.readFileSync(dbPath, 'utf8')).toBe('new');
  });
});

describe('备份恢复 - 门面层', () => {
  it('scheduleId 追加在结果末尾，restore 原样委托', async () => {
    const service = new DatabaseService();
    const dataSource = { options: { type: 'mysql' } } as any;
    service.connectionService = { getActiveConnection: vi.fn().mockResolvedValue(dataSource) } as any;
    const dialect = {
      backupDatabase: vi.fn().mockResolvedValue('备份成功：/tmp/a.sql'),
      restoreDatabase: vi.fn().mockResolvedValue(undefined)
    };
    service.getDatabaseService = vi.fn().mockReturnValue(dialect) as any;

    await expect(service.backupDatabase('c1', 'db', { scheduleId: 's42' })).resolves.toBe(
      '备份成功：/tmp/a.sql[schedule:s42]'
    );
    expect(dialect.backupDatabase).toHaveBeenCalledWith(dataSource, 'db', { scheduleId: 's42' });
    await expect(service.backupDatabase('c1', 'db')).resolves.toBe('备份成功：/tmp/a.sql');

    await service.restoreDatabase('c1', 'db', '/tmp/a.sql', { foo: 1 });
    expect(dialect.restoreDatabase).toHaveBeenCalledWith(dataSource, 'db', '/tmp/a.sql', { foo: 1 });
  });
});

describe('备份恢复 - HTTP 路由与计划配置', () => {
  let tempDir = '';
  let previousDataDir: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-schedules-'));
    previousDataDir = process.env.DB_TOOL_DATA_DIR;
    process.env.DB_TOOL_DATA_DIR = tempDir;
  });

  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.DB_TOOL_DATA_DIR;
    else process.env.DB_TOOL_DATA_DIR = previousDataDir;
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('backup/restore 缺少必填参数时拒绝', async () => {
    await expect(handleDatabaseRoutes('/api/database/backup', {})).rejects.toThrow('Missing parameter: id');
    await expect(handleDatabaseRoutes('/api/database/backup', { id: 'c1' })).rejects.toThrow(
      'Missing parameter: databaseName'
    );
    await expect(handleDatabaseRoutes('/api/database/restore', { id: 'c1', databaseName: 'db' })).rejects.toThrow(
      'Missing parameter: filePath'
    );
  });

  it('新增计划钳制间隔与 enabled，更新时忽略运行时字段', async () => {
    const added: any = await handleDatabaseRoutes('/api/database/addBackupSchedule', {
      connectionId: 'c1',
      databaseName: 'db',
      intervalMinutes: 0,
      enabled: 'yes'
    });
    // 0 被 `Number(x) || 60` 视为缺省，回落到默认的 60 分钟
    expect(added.schedule.intervalMinutes).toBe(60);
    expect(added.schedule.enabled).toBe(true);
    expect(added.schedule.id).toBeTruthy();

    const updated: any = await handleDatabaseRoutes('/api/database/updateBackupSchedule', {
      id: added.schedule.id,
      intervalMinutes: -5,
      enabled: 0,
      connectionId: 'c2',
      lastRunAt: 123456,
      createdAt: 0
    });
    expect(updated.schedule).toMatchObject({
      id: added.schedule.id,
      connectionId: 'c2',
      intervalMinutes: 1,
      enabled: false,
      createdAt: added.schedule.createdAt
    });
    expect(updated.schedule.lastRunAt).toBeUndefined();
  });

  it('未知 id 的更新与删除报错', async () => {
    await expect(handleDatabaseRoutes('/api/database/updateBackupSchedule', { id: 'nope' })).rejects.toThrow(
      '备份计划不存在: nope'
    );
    await expect(handleDatabaseRoutes('/api/database/deleteBackupSchedule', { id: 'nope' })).rejects.toThrow(
      '备份计划不存在: nope'
    );
  });

  it('手动执行计划透传 scheduleId，成功后才持久化 lastRunAt', async () => {
    const added: any = await handleDatabaseRoutes('/api/database/addBackupSchedule', {
      connectionId: 'c1',
      databaseName: 'db'
    });
    const dataSource = { options: { type: 'mysql' } } as any;
    vi.spyOn(ConnectionService.prototype, 'getActiveConnection').mockResolvedValue(dataSource);
    const dialect = { backupDatabase: vi.fn().mockResolvedValue('备份成功：/tmp/x.sql') };
    vi.spyOn(DatabaseService.prototype, 'getDatabaseService').mockReturnValue(dialect as any);

    const result: any = await handleDatabaseRoutes('/api/database/runBackupSchedule', { id: added.schedule.id });
    expect(result).toMatchObject({
      success: true,
      result: `备份成功：/tmp/x.sql[schedule:${added.schedule.id}]`
    });
    expect(dialect.backupDatabase).toHaveBeenCalledWith(dataSource, 'db', { scheduleId: added.schedule.id });

    const listed: any = await handleDatabaseRoutes('/api/database/getBackupSchedules', {});
    expect(listed.schedules[0].lastRunAt).toBeGreaterThan(0);
  });

  it('远程代理连接（复合 id）不允许备份/恢复', async () => {
    await expect(
      handleDatabaseRoutes('/api/database/backup', { id: 'proxy1::conn9', databaseName: 'db' })
    ).rejects.toThrow('远程代理连接');
    await expect(
      handleDatabaseRoutes('/api/database/restore', {
        id: 'proxy1::conn9',
        databaseName: 'db',
        filePath: 'x.sql'
      })
    ).rejects.toThrow('远程代理连接');
  });

  it('listBackups / restore 拒绝经远程代理转发的请求', async () => {
    await expect(
      handleDatabaseRoutes('/api/database/listBackups', {}, { 'x-db-tool-proxy': '1' })
    ).rejects.toThrow('本地访问');
    await expect(
      handleDatabaseRoutes(
        '/api/database/restore',
        { id: 'c1', databaseName: 'db', filePath: 'x.sql' },
        { 'x-db-tool-proxy': '1' }
      )
    ).rejects.toThrow('本地访问');
  });

  it('数据库名拒绝 shell 元字符、路径分隔符与控制字符', async () => {
    for (const bad of ['a;rm -rf /', 'a b', '../x', 'a/b', 'a\u0000b', 'a$b']) {
      await expect(
        handleDatabaseRoutes('/api/database/backup', { id: 'c1', databaseName: bad })
      ).rejects.toThrow('非法字符');
    }
  });

  it('restore 只接受 backups/ 目录内的文件（含 .. 逃逸与绝对路径）', async () => {
    const backupDir = path.join(tempDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'ok.sql'), 'SELECT 1;');
    for (const bad of ['../' + path.basename(tempDir) + '/ok.sql', '../../etc/passwd', '/etc/passwd', '..']) {
      await expect(
        handleDatabaseRoutes('/api/database/restore', { id: 'c1', databaseName: 'db', filePath: bad })
      ).rejects.toThrow('路径不合法');
    }
    // 目录内但不存在的文件：路径校验通过，报"不存在"而非"不合法"
    await expect(
      handleDatabaseRoutes('/api/database/restore', { id: 'c1', databaseName: 'db', filePath: 'missing.sql' })
    ).rejects.toThrow('不存在');
  });

  it('listBackups 仅列出 backups/ 下的普通文件，按时间倒序并忽略隐藏文件', async () => {
    const backupDir = path.join(tempDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const old = path.join(backupDir, 'old.sql');
    const recent = path.join(backupDir, 'recent.sql');
    fs.writeFileSync(old, 'a');
    fs.writeFileSync(recent, 'b');
    fs.writeFileSync(path.join(backupDir, '.restore-123-abc.sql'), 'c');
    fs.mkdirSync(path.join(backupDir, 'subdir'));
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(old, past, past);
    const listed: any = await handleDatabaseRoutes('/api/database/listBackups', {});
    expect(listed.files.map((f: any) => f.name)).toEqual(['recent.sql', 'old.sql']);
  });
});

describe('备份恢复 - 按表过滤 SQL 的表引用识别', () => {
  it.each([
    ['CREATE TABLE users (id int)', ['users']],
    ['DROP TABLE IF EXISTS `mydb`.`users`', ['users']],
    ['ALTER TABLE public.orders ADD COLUMN x int', ['orders']],
    ['INSERT INTO db.t(a) VALUES(1)', ['t']],
    ['UPDATE "T" SET a=1 WHERE b=2', ['T']],
    ['DELETE FROM logs WHERE ts<now()', ['logs']],
    ['TRUNCATE TABLE big', ['big']],
    ['CREATE UNIQUE INDEX ix ON emp (id)', ['emp']],
    ['DROP INDEX IF EXISTS ix ON public.emp', ['emp']],
    ['insert into `weird``name` values (1)', ['weird`name']],
    ['CREATE TABLE [dbo].[Users]([Id] int)', ['Users']]
  ])('识别 %s', (sql, expected) => {
    expect(statementTableRefs(sql)).toEqual(expected);
  });

  it.each([
    'CREATE DATABASE mydb',
    '/* INSERT INTO secrets VALUES(1) */ SELECT 1',
    '-- drop table x\nSELECT 2',
    'SET @x = 1; BEGIN; COMMIT;',
    'SELECT * FROM users'
  ])('%s 无表引用（恢复时保留）', sql => {
    expect(statementTableRefs(sql)).toEqual([]);
  });

  it('表名大小写保留，过滤时按方言无关的小写比较', () => {
    expect(statementTableRefs('UPDATE "Users" SET a=1')).toEqual(['Users']);
    expect(statementTableRefs('UPDATE "users" SET a=1')).toEqual(['users']);
  });
});
