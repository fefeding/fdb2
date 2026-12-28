import { DataSource } from 'typeorm';
import { escape as escapeMySqlValue } from 'mysql2';
import * as fs from 'fs';
import * as readline from 'readline';
import { ServerLocale, tr } from '../../utils/i18n';

/**
 * 纯 Node 的 MySQL 逻辑备份/恢复实现（不依赖 mysqldump / mysql 命令行工具）。
 * 作为本机缺失客户端时的自动降级方案：通过已有的 mysql2 连接导出
 * 建表 DDL、视图、触发器与分批 INSERT 语句，恢复时逐条执行 SQL 文件。
 */

interface QueryRunnerLike {
  query(sql: string, params?: any[]): Promise<any>;
  release?(): void;
}

const DEFAULT_BATCH_SIZE = 1000;
const INSERT_CHUNK_ROWS = 200;

function getRunner(dataSource: DataSource): QueryRunnerLike {
  const runner = (dataSource as any).createQueryRunner?.();
  if (runner && typeof runner.query === 'function') {
    return {
      query: (sql: string, params?: any[]) => runner.query(sql, params),
      release: () => runner.release?.()
    };
  }
  return { query: (sql: string, params?: any[]) => (dataSource as any).query(sql, params) };
}

function quoteIdent(name: string): string {
  return '`' + String(name).replace(/`/g, '``') + '`';
}

function qualified(database: string, name: string): string {
  return `${quoteIdent(database)}.${quoteIdent(name)}`;
}

function escapeValue(value: any): string {
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value) && !(value instanceof Date)) {
    return escapeMySqlValue(JSON.stringify(value));
  }
  return escapeMySqlValue(value);
}

async function createWriter(file: string) {
  const stream = fs.createWriteStream(file, { encoding: 'utf8' });
  let streamError: Error | undefined;
  stream.on('error', (err) => {
    streamError = err;
  });

  return {
    async write(chunk: string): Promise<void> {
      if (streamError) throw streamError;
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          cleanup();
          resolve();
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        const cleanup = () => {
          stream.removeListener('drain', onDrain);
          stream.removeListener('error', onError);
        };
        stream.once('drain', onDrain);
        stream.once('error', onError);
        if (stream.write(chunk)) {
          cleanup();
          resolve();
        }
      });
    },
    close(): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        if (streamError) return reject(streamError);
        stream.once('error', reject);
        stream.end(() => {
          stream.removeListener('error', reject);
          resolve();
        });
      });
    }
  };
}

type SqlWriter = Awaited<ReturnType<typeof createWriter>>;

async function dumpTable(
  runner: QueryRunnerLike,
  writer: SqlWriter,
  database: string,
  table: string,
  batchSize: number,
  report?: LogicalBackupOptions['onProgress'],
  tableIndex = 1,
  tableTotal = 1,
  locale?: ServerLocale
): Promise<void> {
  const fullName = qualified(database, table);
  report?.({
    text: tr(locale, `正在备份表 ${table}（${tableIndex}/${tableTotal}）`, `Backing up table ${table} (${tableIndex}/${tableTotal})`),
    progress: Math.round(((tableIndex - 1) / tableTotal) * 100)
  });
  const ddlRows = await runner.query(`SHOW CREATE TABLE ${fullName}`);
  const createSql = ddlRows?.[0]?.['Create Table'] || ddlRows?.[0]?.['create table'];
  if (!createSql) throw new Error(`无法获取表 ${table} 的建表语句`);

  await writer.write(`DROP TABLE IF EXISTS ${quoteIdent(table)};\n${createSql};\n\n`);

  const columnRows = await runner.query(
    'SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
    [database, table]
  );
  const columnNames: string[] = (columnRows || []).map((row: any) => row.name);
  if (columnNames.length === 0) return;

  const columnsSql = columnNames.map(quoteIdent).join(', ');
  let offset = 0;
  while (true) {
    const rows = await runner.query(`SELECT * FROM ${fullName} LIMIT ${batchSize} OFFSET ${offset}`);
    if (!rows || rows.length === 0) break;

    for (let i = 0; i < rows.length; i += INSERT_CHUNK_ROWS) {
      const chunk = rows.slice(i, i + INSERT_CHUNK_ROWS);
      const tuples = chunk
        .map((row: any) => `(${columnNames.map((col) => escapeValue(row[col])).join(', ')})`)
        .join(',\n  ');
      await writer.write(`INSERT INTO ${quoteIdent(table)} (${columnsSql}) VALUES\n  ${tuples};\n`);
    }

    offset += rows.length;
    report?.({
      text: tr(
        locale,
        `正在备份表 ${table}（${tableIndex}/${tableTotal}），已导出 ${offset} 行`,
        `Backing up table ${table} (${tableIndex}/${tableTotal}), ${offset} rows exported`
      ),
      progress: Math.min(99, Math.round(((tableIndex - 1) / tableTotal) * 100))
    });
    if (rows.length < batchSize) break;
  }
  await writer.write('\n');
}

async function dumpView(
  runner: QueryRunnerLike,
  writer: SqlWriter,
  database: string,
  view: string,
  locale?: ServerLocale
): Promise<void> {
  try {
    const rows = await runner.query(`SHOW CREATE VIEW ${qualified(database, view)}`);
    const createSql = rows?.[0]?.['Create View'] || rows?.[0]?.['create view'];
    if (createSql) {
      await writer.write(`DROP VIEW IF EXISTS ${quoteIdent(view)};\n${createSql};\n\n`);
    }
  } catch (error: any) {
    const reason = String(error?.message || error).replace(/\s+/g, ' ');
    await writer.write(`-- ${tr(locale, `跳过视图 ${view}`, `Skipped view ${view}`)}: ${reason}\n\n`);
  }
}

async function dumpTriggers(
  runner: QueryRunnerLike,
  writer: SqlWriter,
  database: string,
  locale?: ServerLocale
): Promise<void> {
  try {
    const triggers = await runner.query(
      'SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? ORDER BY TRIGGER_NAME',
      [database]
    );
    for (const item of triggers || []) {
      const rows = await runner.query(`SHOW CREATE TRIGGER ${qualified(database, item.name)}`);
      const createSql = rows?.[0]?.['SQL Original Statement'] || rows?.[0]?.['sql original statement'];
      if (!createSql) continue;
      await writer.write(
        `DELIMITER ;;\nDROP TRIGGER IF EXISTS ${quoteIdent(item.name)};;\n${createSql.replace(/;\s*$/, '')};;\nDELIMITER ;\n\n`
      );
    }
  } catch (error: any) {
    await writer.write(`-- ${tr(locale, '跳过触发器', 'Skipped triggers')}: ${String(error?.message || error).replace(/\s+/g, ' ')}\n\n`);
  }
}

export interface LogicalBackupOptions {
  batchSize?: number;
  locale?: ServerLocale;
  onProgress?: (event: { text: string; progress?: number }) => void;
}

/** 通过数据库连接生成 .sql 逻辑备份，不调用任何外部命令 */
export async function logicalBackupMysql(
  dataSource: DataSource,
  databaseName: string,
  backupFile: string,
  options: LogicalBackupOptions = {}
): Promise<void> {
  const report = options.onProgress;
  const batchSize = Math.max(1, Math.floor(Number(options.batchSize) || DEFAULT_BATCH_SIZE));
  const runner = getRunner(dataSource);
  const writer = await createWriter(backupFile);
  let snapshotStarted = false;

  try {
    // 尽量使用 InnoDB 一致性快照，保证表结构与数据处于同一时间点；不支持时降级为普通导出
    try {
      await runner.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await runner.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
      snapshotStarted = true;
    } catch {
      try {
        await runner.query('ROLLBACK');
      } catch {
        // 忽略回滚失败
      }
    }

    await writer.write(
      `-- MySQL logical backup\n-- Database: ${databaseName}\n-- Generated: ${new Date().toISOString()}\n\n`
    );
    await writer.write('SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n\n');

    const tables = await runner.query(
      'SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
      [databaseName]
    );

    const views: string[] = [];
    const baseTables = (tables || []).filter((row: any) => String(row.type || '').toUpperCase() === 'BASE TABLE');
    report?.({
      text: tr(options.locale, `共发现 ${baseTables.length} 张表，开始导出`, `Found ${baseTables.length} tables, starting export`),
      progress: 0
    });

    for (let i = 0; i < baseTables.length; i++) {
      const name = baseTables[i].name;
      await dumpTable(runner, writer, databaseName, name, batchSize, report, i + 1, baseTables.length, options.locale);
    }
    for (const row of tables || []) {
      if (String(row.type || '').toUpperCase() === 'VIEW') views.push(row.name);
    }
    for (const view of views) {
      await dumpView(runner, writer, databaseName, view, options.locale);
    }
    await dumpTriggers(runner, writer, databaseName, options.locale);

    report?.({ text: tr(options.locale, '正在完成备份文件写入...', 'Finalizing backup file...'), progress: 99 });
    await writer.write('SET FOREIGN_KEY_CHECKS=1;\n');
    if (snapshotStarted) await runner.query('COMMIT');
    await writer.close();
  } catch (error) {
    try {
      if (snapshotStarted) await runner.query('ROLLBACK');
    } catch {
      // 忽略回滚失败
    }
    try {
      await writer.close();
    } catch {
      // 忽略关闭失败
    }
    throw error;
  } finally {
    runner.release?.();
  }
}

/** 按当前 delimiter 切出完整 SQL 语句，忽略引号与块注释内的分隔符 */
function takeStatements(text: string, delimiter: string): { statements: string[]; remainder: string } {
  const statements: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let inBlockComment = false;
  let lineComment = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\' && quote !== '`') {
        i++;
      } else if (ch === quote) {
        if (next === quote) i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '-' && next === '-' && (text[i + 2] === ' ' || text[i + 2] === '\n' || text[i + 2] === '\t')) {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === '#') {
      lineComment = true;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (text.startsWith(delimiter, i)) {
      statements.push(text.slice(start, i));
      i += delimiter.length - 1;
      start = i + 1;
    }
  }

  return { statements, remainder: text.slice(start) };
}

function stripLeadingComments(statement: string): string {
  let sql = statement.trim();
  while (sql) {
    if (sql.startsWith('--') || sql.startsWith('#')) {
      const newline = sql.indexOf('\n');
      sql = newline === -1 ? '' : sql.slice(newline + 1).trim();
    } else if (sql.startsWith('/*')) {
      const end = sql.indexOf('*/');
      sql = end === -1 ? '' : sql.slice(end + 2).trim();
    } else {
      break;
    }
  }
  return sql;
}

/** 逐条执行 .sql 备份文件，不调用 mysql 命令（支持 DELIMITER 与引号中的分号） */
export async function logicalRestoreMysql(
  dataSource: DataSource,
  filePath: string,
  onProgress?: (event: { text: string; progress?: number }) => void,
  locale?: ServerLocale
): Promise<void> {
  const runner = getRunner(dataSource);
  let executedCount = 0;
  try {
    await runner.query('SET FOREIGN_KEY_CHECKS=0');
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let delimiter = ';';
    let buffer = '';

    const execute = async (sql: string) => {
      const cleaned = stripLeadingComments(sql);
      if (!cleaned) return;
      await runner.query(cleaned);
      executedCount++;
      if (executedCount % 20 === 0) {
        onProgress?.({
          text: tr(locale, `已恢复 ${executedCount} 条 SQL 语句`, `Restored ${executedCount} SQL statements`)
        });
      }
    };

    for await (const line of reader) {
      const trimmed = line.trim();
      const delimiterMatch = trimmed.match(/^DELIMITER\s+(\S+)\s*$/i);
      if (delimiterMatch) {
        delimiter = delimiterMatch[1];
        continue;
      }
      if (!buffer && (!trimmed || trimmed.startsWith('--') || trimmed.startsWith('#'))) continue;
      if (!buffer && trimmed.startsWith('/*') && trimmed.includes('*/')) continue;

      buffer += line + '\n';
      const { statements, remainder } = takeStatements(buffer, delimiter);
      buffer = remainder;
      for (const stmt of statements) {
        await execute(stmt);
      }
    }

    if (stripLeadingComments(buffer)) await execute(buffer);
    await runner.query('SET FOREIGN_KEY_CHECKS=1');
  } finally {
    runner.release?.();
  }
}
