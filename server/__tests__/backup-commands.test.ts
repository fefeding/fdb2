import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync } from 'child_process';

vi.mock('child_process', () => ({ execSync: vi.fn(), execFileSync: vi.fn() }));

import { MySQLService } from '../service/database/mysql.service';
import { PostgreSQLService } from '../service/database/postgres.service';
import { OracleService } from '../service/database/oracle.service';
import { SQLServerService } from '../service/database/mssql.service';
import { runShellCommand } from '../utils/shell-command';

const execMock = vi.mocked(execSync);
const TIMESTAMP = '2026-01-02T03-04-05-000Z';
// Windows 简体中文 cmd.exe: "'mysqldump' 不是内部或外部命令，也不是可运行的程序或批处理文件。" (GBK)
const GBK_MYSQLDUMP_NOT_FOUND = Buffer.from(
  '276d7973716c64756d702720b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1eea3acd2b2b2bbcac7bfc9d4cbd0d0b5c4b3ccd0f2bbf2c5fab4a6c0edcec4bcfea1a3',
  'hex'
);

describe('备份恢复 - 外部命令与 SQL 拼装', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-backup-cmd-'));
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    execMock.mockReset();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('MySQL 备份命令包含自定义端口与密码', async () => {
    const result = await new MySQLService().backupDatabase(
      { options: { host: 'db.internal', port: 3307, username: 'root', password: 'secret' } } as any,
      'shop',
      { path: tempDir }
    );

    const backupFile = path.join(tempDir, `shop_${TIMESTAMP}.sql`);
    expect(result).toBe(`备份成功：${backupFile}`);
    expect(execMock.mock.calls[0][0]).toContain('-h db.internal -P 3307 -u root -psecret shop >');
    expect(execMock.mock.calls[0][0]).toContain(`"${backupFile}"`);
    expect(execMock.mock.calls[0][0]).toMatch(/mysqldump(\.exe)?/);
    expect(execMock.mock.calls[0][1]).toMatchObject({ encoding: 'buffer' });
  });

  it('MySQL 无密码时不生成 -p 参数，端口缺省为 3306', async () => {
    await new MySQLService().backupDatabase(
      { options: { username: 'admin' } } as any,
      'shop',
      { path: tempDir }
    );

    const backupFile = path.join(tempDir, `shop_${TIMESTAMP}.sql`);
    const command = String(execMock.mock.calls[0][0]);
    expect(command).toContain('-h localhost -P 3306 -u admin shop >');
    expect(command).toContain(`"${backupFile}"`);
    // 只校验重定向前的命令参数，避免临时目录名（如 fdb2-backup-cmd-ppxxx）偶然包含 "-p"
    expect(command.split(' > ')[0]).not.toMatch(/(?:^|\s)-p/);
  });

  it('MySQL 恢复使用输入重定向', async () => {
    await new MySQLService().restoreDatabase(
      { options: { host: 'db.internal', port: 3307, username: 'root', password: 'secret' } } as any,
      'shop',
      '/tmp/dump.sql'
    );

    const command = String(execMock.mock.calls[0][0]);
    expect(command).toContain('mysql -h db.internal -P 3307 -u root -psecret shop <');
    expect(command).toContain('"/tmp/dump.sql"');
    expect(execMock.mock.calls[0][1]).toMatchObject({ encoding: 'buffer' });
  });

  it('PostgreSQL 备份通过 PGPASSWORD 环境变量传递密码', async () => {
    await new PostgreSQLService().backupDatabase(
      { options: { host: 'db.internal', port: 5433, username: 'admin', password: 'secret' } } as any,
      'shop',
      { path: tempDir }
    );

    const backupFile = path.join(tempDir, `shop_${TIMESTAMP}.sql`);
    expect(String(execMock.mock.calls[0][0])).toContain('-h db.internal -p 5433 -U admin -d shop >');
    expect(String(execMock.mock.calls[0][0])).toContain(`"${backupFile}"`);
    expect(execMock.mock.calls[0][1]).toMatchObject({
      encoding: 'buffer',
      env: expect.objectContaining({ PGPASSWORD: 'secret' })
    });
    expect(execMock.mock.calls[0][0]).not.toContain('secret');
  });

  it('PostgreSQL 恢复使用 psql -f 并同样传递 PGPASSWORD', async () => {
    await new PostgreSQLService().restoreDatabase(
      { options: { username: 'admin', password: 'secret' } } as any,
      'shop',
      '/tmp/dump.sql'
    );

    const command = String(execMock.mock.calls[0][0]);
    expect(command).toContain('-h localhost -p 5432 -U admin -d shop -f');
    expect(command).toContain('"/tmp/dump.sql"');
    expect(execMock.mock.calls[0][1]).toMatchObject({
      encoding: 'buffer',
      env: expect.objectContaining({ PGPASSWORD: 'secret' })
    });
  });

  it('Oracle 备份写入 RMAN 脚本并在 serviceName 缺省时回退到库名', async () => {
    await new OracleService().backupDatabase(
      { options: { username: 'scott', password: 'tiger' } } as any,
      'shop',
      { path: tempDir }
    );

    const backupFile = path.join(tempDir, `shop_${TIMESTAMP}.bkp`);
    expect(String(execMock.mock.calls[0][0])).toContain(' target scott/tiger@localhost:1521/shop cmdfile=');
    expect(String(execMock.mock.calls[0][0])).toContain(path.join(tempDir, 'backup.rman'));
    expect(fs.readFileSync(path.join(tempDir, 'backup.rman'), 'utf8')).toBe(`BACKUP DATABASE TO DISK '${backupFile}';`);
  });

  it('Oracle 恢复脚本目录取备份文件所在目录', async () => {
    const filePath = path.join(tempDir, 'dump.bkp');
    await new OracleService().restoreDatabase(
      { options: { username: 'scott', password: 'tiger', database: 'ORCL' } } as any,
      'ignored',
      filePath
    );

    expect(String(execMock.mock.calls[0][0])).toContain(' target scott/tiger@localhost:1521/ORCL cmdfile=');
    expect(String(execMock.mock.calls[0][0])).toContain(path.join(tempDir, 'restore.rman'));
    const script = fs.readFileSync(path.join(tempDir, 'restore.rman'), 'utf8');
    expect(script).toContain('SHUTDOWN IMMEDIATE;');
    expect(script).toContain('STARTUP MOUNT;');
    expect(script).toContain(`RESTORE DATABASE FROM DISK '${filePath}';`);
    expect(script).toContain('RECOVER DATABASE;');
    expect(script).toContain('ALTER DATABASE OPEN;');
  });

  it('MSSQL 备份生成带方括号的 BACKUP DATABASE，恢复按单用户→还原→多用户顺序执行', async () => {
    const sqls: string[] = [];
    const dataSource = { query: vi.fn(async (sql: string) => void sqls.push(sql)) } as any;
    const service = new SQLServerService();

    const result = await service.backupDatabase(dataSource, 'shop', { path: tempDir });
    const backupFile = path.join(tempDir, `shop_${TIMESTAMP}.bak`);
    expect(result).toBe(`备份成功：${backupFile}`);
    expect(sqls).toEqual([`BACKUP DATABASE [shop] TO DISK = '${backupFile}' WITH INIT`]);

    sqls.length = 0;
    await service.restoreDatabase(dataSource, 'shop', '/tmp/dump.bak');
    expect(sqls).toEqual([
      'ALTER DATABASE [shop] SET SINGLE_USER WITH ROLLBACK IMMEDIATE',
      "RESTORE DATABASE [shop] FROM DISK = '/tmp/dump.bak' WITH REPLACE",
      'ALTER DATABASE [shop] SET MULTI_USER'
    ]);
  });

  it('MSSQL 还原中途失败时不会执行恢复多用户模式', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sqls: string[] = [];
    const dataSource = {
      query: vi.fn(async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('RESTORE DATABASE')) throw new Error('restore boom');
      })
    } as any;

    await expect(new SQLServerService().restoreDatabase(dataSource, 'shop', '/tmp/dump.bak')).rejects.toThrow(
      '恢复失败: restore boom'
    );
    expect(sqls).toHaveLength(2);
    expect(sqls[1]).not.toContain('MULTI_USER');
  });

  it('外部命令异常时统一包装为备份失败', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    execMock.mockImplementationOnce(() => {
      throw new Error('dump boom');
    });
    await expect(
      new MySQLService().backupDatabase({ options: { username: 'root' } } as any, 'shop', { path: tempDir })
    ).rejects.toThrow('备份失败: dump boom');
  });

  it('Windows 中文 cmd.exe 的 GBK 报错解码为可读中文，并提示安装 mysqldump', () => {
    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = GBK_MYSQLDUMP_NOT_FOUND;
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    let caught = '';
    try {
      runShellCommand(
        'mysqldump -h server.jm47.com -P 3306 -u root -pdl@123456 db_account > backup.sql',
        { cli: 'mysqldump', secrets: ['dl@123456'] }
      );
    } catch (error: any) {
      caught = error.message;
    }

    expect(caught).toContain('未找到命令 mysqldump');
    expect(caught).toContain("'mysqldump' 不是内部或外部命令");
    expect(caught).not.toContain('\uFFFD');
    expect(caught).not.toContain('dl@123456');
  });

  it('命令执行失败时保留解码后的错误信息并隐藏密码', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = Buffer.from('mysqldump: Got error: 1045: Access denied for user', 'utf8');
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    let caught = '';
    try {
      await new MySQLService().backupDatabase(
        { options: { username: 'root', password: 'dl@123456' } } as any,
        'shop',
        { path: tempDir }
      );
    } catch (error: any) {
      caught = error.message;
    }

    expect(caught).toContain('Access denied for user');
    expect(caught).toContain('-p***');
    expect(caught).not.toContain('dl@123456');
  });
});
