import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync } from 'child_process';

vi.mock('child_process', () => ({ execSync: vi.fn(), execFileSync: vi.fn() }));

import { logicalBackupMysql, logicalRestoreMysql } from '../service/database/mysql-logical-backup';
import { MySQLService } from '../service/database/mysql.service';
import { runShellCommand } from '../utils/shell-command';

const execMock = vi.mocked(execSync);
// Windows 简体中文 cmd.exe: "'mysqldump' 不是内部或外部命令，也不是可运行的程序或批处理文件。" (GBK)
const GBK_NOT_FOUND = Buffer.from(
  '276d7973716c64756d702720b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1eea3acd2b2b2bbcac7bfc9d4cbd0d0b5c4b3ccd0f2bbf2c5fab4a6c0edcec4bcfea1a3',
  'hex'
);

function createDataSource(rows: any[] = []) {
  const executed: string[] = [];
  const query = vi.fn(async (sql: string, params?: any[]) => {
    executed.push(sql);
    if (sql.includes('information_schema.TABLES') && sql.includes('TABLE_TYPE')) {
      return [
        { name: 'users', type: 'BASE TABLE' },
        { name: 'v_users', type: 'VIEW' }
      ];
    }
    if (sql.startsWith('SHOW CREATE TABLE')) {
      return [{ 'Create Table': 'CREATE TABLE `users` (\n  `id` int NOT NULL,\n  `name` varchar(100)\n)' }];
    }
    if (sql.includes('information_schema.COLUMNS')) {
      return [{ name: 'id' }, { name: 'name' }, { name: 'meta' }];
    }
    if (sql.startsWith('SELECT * FROM')) {
      const offset = Number(sql.match(/OFFSET (\d+)/)?.[1] || 0);
      return rows.slice(offset, offset + 2);
    }
    if (sql.startsWith('SHOW CREATE VIEW')) {
      return [{ 'Create View': 'CREATE ALGORITHM=UNDEFINED VIEW `v_users` AS select `id` from `users`' }];
    }
    if (sql.includes('information_schema.TRIGGERS')) {
      return [{ name: 'trg_users' }];
    }
    if (sql.startsWith('SHOW CREATE TRIGGER')) {
      return [{ 'SQL Original Statement': 'CREATE TRIGGER `trg_users` BEFORE INSERT ON `users` FOR EACH ROW BEGIN SET NEW.id=1; END' }];
    }
    return [];
  });
  const dataSource: any = {
    options: { host: 'server.jm47.com', port: 3306, username: 'root', password: 'dl@123456' },
    query,
    createQueryRunner: () => ({ query, release: vi.fn() })
  };
  return { dataSource, executed };
}

describe('MySQL 纯 Node 逻辑备份与恢复', () => {
  let tempDir = '';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-logical-backup-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    execMock.mockReset();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('分批导出表结构、转义特殊字符、视图和触发器，不调用外部命令', async () => {
    const rows = [
      { id: 1, name: "O'Brien; DROP TABLE x", meta: { tag: 'a' } },
      { id: 2, name: '反斜杠\\与换行\n', meta: null },
      { id: 3, name: 'last', meta: undefined }
    ];
    const { dataSource, executed } = createDataSource(rows);
    const outFile = path.join(tempDir, 'dump.sql');

    await logicalBackupMysql(dataSource, 'db_account', outFile, { batchSize: 2 });

    const sql = fs.readFileSync(outFile, 'utf8');
    expect(executed).toContain('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    expect(sql).toContain('SET FOREIGN_KEY_CHECKS=0;');
    expect(sql).toContain('DROP TABLE IF EXISTS `users`;');
    expect(sql).toContain('CREATE TABLE `users`');
    expect(sql).toContain("'O\\'Brien; DROP TABLE x'");
    expect(sql).toContain("'{\\\"tag\\\":\\\"a\\\"}'");
    expect(sql).toContain('INSERT INTO `users` (`id`, `name`, `meta`) VALUES');
    expect(sql.match(/INSERT INTO `users`/g)).toHaveLength(2);
    expect(sql).toContain('DROP VIEW IF EXISTS `v_users`;');
    expect(sql).toContain('DELIMITER ;;');
    expect(sql).toContain('CREATE TRIGGER `trg_users`');
    expect(sql).toContain('SET FOREIGN_KEY_CHECKS=1;');
    expect(executed).toContain('COMMIT');
    expect(execMock).not.toHaveBeenCalled();
  });

  it('恢复时按 delimiter 拆分语句，保留字符串与触发器中的分号', async () => {
    const dump = [
      '-- MySQL logical backup',
      'SET NAMES utf8mb4;',
      'DROP TABLE IF EXISTS `users`;',
      'INSERT INTO `users` (`id`, `name`) VALUES',
      "  (1, 'a;b'), (2, 'O\\'Brien');",
      'DELIMITER ;;',
      'CREATE TRIGGER `trg_users` BEFORE INSERT ON `users` FOR EACH ROW BEGIN SET NEW.id=1; END;;',
      'DELIMITER ;',
      'SET FOREIGN_KEY_CHECKS=1;',
      ''
    ].join('\n');
    const inFile = path.join(tempDir, 'restore.sql');
    fs.writeFileSync(inFile, dump, 'utf8');

    const { dataSource, executed } = createDataSource();
    await logicalRestoreMysql(dataSource, inFile);

    expect(executed[0]).toBe('SET FOREIGN_KEY_CHECKS=0');
    expect(executed).toContain('SET NAMES utf8mb4');
    expect(executed).toContain('DROP TABLE IF EXISTS `users`');
    expect(executed.some((s) => s.startsWith('INSERT INTO `users`') && s.includes("'a;b'") && s.includes("(2, 'O\\'Brien')"))).toBe(true);
    expect(executed.some((s) => s.startsWith('CREATE TRIGGER `trg_users`') && s.includes('SET NEW.id=1; END'))).toBe(true);
    expect(executed[executed.length - 1]).toBe('SET FOREIGN_KEY_CHECKS=1');
  });

  it('逻辑备份过程中持续上报表级进度', async () => {
    const { dataSource } = createDataSource([
      { id: 1, name: 'a', meta: null },
      { id: 2, name: 'b', meta: null },
      { id: 3, name: 'c', meta: null }
    ]);
    const events: any[] = [];
    await logicalBackupMysql(dataSource, 'db_account', path.join(tempDir, 'progress.sql'), {
      batchSize: 2,
      onProgress: (event) => events.push(event)
    });

    expect(events.length).toBeGreaterThan(2);
    expect(events.some((e) => /正在备份表 users/.test(e.text))).toBe(true);
    expect(events.some((e) => /已导出 3 行/.test(e.text))).toBe(true);
    expect(events.some((e) => typeof e.progress === 'number' && e.progress >= 0)).toBe(true);
  });

  it('mysqldump 路径也会在开始执行时上报状态', async () => {
    execMock.mockImplementationOnce(() => Buffer.alloc(0));
    const { dataSource } = createDataSource();
    const events: any[] = [];
    await new MySQLService().backupDatabase(dataSource, 'db_account', {
      path: tempDir,
      onProgress: (event: any) => events.push(event)
    });

    expect(events[0]?.text).toContain('正在执行 mysqldump');
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('生成的备份文件可被纯 Node 恢复逻辑完整解析', async () => {
    const rows = [{ id: 1, name: "O'Brien; x", meta: { a: 1 } }];
    const { dataSource: source } = createDataSource(rows);
    const outFile = path.join(tempDir, 'roundtrip.sql');
    await logicalBackupMysql(source, 'db_account', outFile, { batchSize: 2 });

    const { dataSource: target, executed } = createDataSource();
    await logicalRestoreMysql(target, outFile);

    expect(executed).toContain('CREATE TABLE `users` (\n  `id` int NOT NULL,\n  `name` varchar(100)\n)');
    expect(executed.some((s) => s.startsWith('INSERT INTO `users`') && s.includes("'O\\'Brien; x'"))).toBe(true);
    expect(executed.some((s) => s.startsWith('CREATE TRIGGER `trg_users`') && s.includes('BEGIN SET NEW.id=1; END'))).toBe(true);
  });

  it('缺失 mysqldump 时 backupDatabase 自动降级为纯 Node 备份', async () => {
    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = GBK_NOT_FOUND;
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    const { dataSource } = createDataSource([{ id: 1, name: 'alice', meta: null }]);
    const result = await new MySQLService().backupDatabase(dataSource, 'db_account', { path: tempDir });

    expect(result).toContain('备份成功（纯 Node 逻辑备份，未依赖 mysqldump）');
    const file = result.match(/：(.*)$/)?.[1];
    expect(file && fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file!, 'utf8')).toContain('INSERT INTO `users`');
    expect(dataSource.query).toHaveBeenCalled();
  });

  it('英文语言环境下，备份结果、进度和未找到命令提示均为英文', async () => {
    const events: any[] = [];
    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = GBK_NOT_FOUND;
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    const { dataSource } = createDataSource([{ id: 1, name: 'alice', meta: null }]);
    const result = await new MySQLService().backupDatabase(dataSource, 'db_account', {
      path: tempDir,
      locale: 'en-US',
      onProgress: (e: any) => events.push(e)
    });

    expect(result).toMatch(/^Backup succeeded \(pure Node logical backup, no mysqldump required\): /);
    expect(events.some((e) => /Backing up table users/.test(e.text))).toBe(true);
    expect(events.some((e) => /mysqldump not found/.test(e.text))).toBe(true);
  });

  it('英文语言环境下，外部命令缺失的错误提示为英文', () => {
    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = GBK_NOT_FOUND;
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    expect(() =>
      runShellCommand('mysqldump -u root db_account', { cli: 'mysqldump', locale: 'en-US' })
    ).toThrow(/Command not found: mysqldump/);
  });

  it('非工具缺失错误不触发降级，仍返回可读的失败原因', async () => {
    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = Buffer.from('mysqldump: Got error: 1045: Access denied', 'utf8');
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    const { dataSource } = createDataSource();
    await expect(new MySQLService().backupDatabase(dataSource, 'db_account', { path: tempDir })).rejects.toThrow(
      '备份失败: Command failed:'
    );
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('缺失 mysql 命令时 restoreDatabase 自动降级为纯 Node 恢复', async () => {
    const inFile = path.join(tempDir, 'restore.sql');
    fs.writeFileSync(inFile, 'DROP TABLE IF EXISTS `users`;\nINSERT INTO `users` VALUES (1);\n', 'utf8');

    const failure: any = new Error('Command failed');
    failure.status = 1;
    failure.stderr = Buffer.from(
      '276d7973716c2720b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1eea3acd2b2b2bbcac7bfc9d4cbd0d0b5c4b3ccd0f2bbf2c5fab4a6c0edcec4bcfea1a3',
      'hex'
    );
    execMock.mockImplementationOnce(() => {
      throw failure;
    });

    const { dataSource, executed } = createDataSource();
    await new MySQLService().restoreDatabase(dataSource, 'db_account', inFile);

    expect(executed).toContain('DROP TABLE IF EXISTS `users`');
    expect(executed).toContain('INSERT INTO `users` VALUES (1)');
  });
});
