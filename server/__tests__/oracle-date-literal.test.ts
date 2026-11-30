import { describe, expect, it } from 'vitest';
import { formatValue, generateInsertSQL, generateUpdateSQL, generateDeleteSQL } from '../index';

const quote = (id: string) => `"${id}"`;

describe('formatValue - Oracle 日期字面量', () => {
  it('DATE 列的 YYYY-MM-DD HH:mm:ss 字符串走 TO_DATE（修复 ORA-01861）', () => {
    expect(formatValue('oracle', '2024-06-26 15:37:00', 'DATE(7)'))
      .toBe("TO_DATE('2024-06-26 15:37:00', 'YYYY-MM-DD HH24:MI:SS')");
  });

  it('TIMESTAMP 列保留小数秒并走 TO_TIMESTAMP', () => {
    expect(formatValue('oracle', '2024-06-26 15:37:00.123456', 'TIMESTAMP(6)'))
      .toBe("TO_TIMESTAMP('2024-06-26 15:37:00.123456', 'YYYY-MM-DD HH24:MI:SS.FF')");
  });

  it('ISO 格式的 T/Z 被归一为 Oracle 可解析的字面量', () => {
    expect(formatValue('oracle', '2024-06-26T15:37:00Z', 'DATE(7)'))
      .toBe("TO_DATE('2024-06-26 15:37:00', 'YYYY-MM-DD HH24:MI:SS')");
  });

  it('仅日期字符串走 TO_DATE(YYYY-MM-DD)', () => {
    expect(formatValue('oracle', '2024-06-26', 'DATE(7)'))
      .toBe("TO_DATE('2024-06-26', 'YYYY-MM-DD')");
  });

  it('非日期字符串按原样输出，不静默改写', () => {
    expect(formatValue('oracle', 'not-a-date', 'DATE(7)')).toBe("'not-a-date'");
  });

  it('VARCHAR 列即使长得像日期也保持普通字符串，避免误转', () => {
    expect(formatValue('oracle', '2024-06-26 15:37:00', 'VARCHAR2(50)'))
      .toBe("'2024-06-26 15:37:00'");
    expect(formatValue('oracle', '2024-06-26 15:37:00')).toBe("'2024-06-26 15:37:00'");
  });

  it('Date 对象走 TO_TIMESTAMP，无需列类型', () => {
    const d = new Date(2024, 5, 26, 15, 37, 0);
    expect(formatValue('oracle', d))
      .toBe("TO_TIMESTAMP('2024-06-26 15:37:00', 'YYYY-MM-DD HH24:MI:SS')");
  });

  it('其它方言行为不变', () => {
    expect(formatValue('mysql', '2024-06-26 15:37:00', 'datetime'))
      .toBe("'2024-06-26 15:37:00'");
    expect(formatValue('postgres', '2024-06-26 15:37:00', 'timestamp'))
      .toBe("'2024-06-26 15:37:00'");
  });

  it('单引号被转义，不会破坏字面量', () => {
    expect(formatValue('oracle', "o'clock", 'DATE(7)')).toBe("'o''clock'");
  });
});

describe('generate*SQL - 列类型透传', () => {
  const dbService = { quoteIdentifier: quote, qualifyTable: (t: string, s: string) => `"${s}"."${t}"` };
  const types = { fid: 'NUMBER(10)', fcreate_time: 'DATE(7)' };

  it('批量提交 UPDATE 生成 TO_DATE（复现终端报错的那条 SQL）', () => {
    const sql = generateUpdateSQL(
      'oracle', 'T_ACCOUNT',
      { fcreate_time: '2024-06-26 15:37:00' },
      { fid: 1 },
      dbService, 'DB_TEST', types
    );
    expect(sql).toBe(
      'UPDATE "DB_TEST"."T_ACCOUNT" SET "fcreate_time" = TO_DATE(\'2024-06-26 15:37:00\', \'YYYY-MM-DD HH24:MI:SS\') WHERE "fid" = 1;'
    );
  });

  it('列名大写（Oracle 数据字典场景）仍能匹配到小写列类型', () => {
    const sql = generateUpdateSQL(
      'oracle', 'T_ACCOUNT',
      { FCREATE_TIME: '2024-06-26 15:37:00' },
      { FID: 1 },
      dbService, 'DB_TEST', types
    );
    expect(sql).toBe(
      'UPDATE "DB_TEST"."T_ACCOUNT" SET "FCREATE_TIME" = TO_DATE(\'2024-06-26 15:37:00\', \'YYYY-MM-DD HH24:MI:SS\') WHERE "FID" = 1;'
    );
  });

  it('DELETE 的日期条件同样带格式掩码', () => {
    const sql = generateDeleteSQL(
      'oracle', 'T_ACCOUNT', { fcreate_time: '2024-06-26 15:37:00' },
      dbService, 'DB_TEST', types
    );
    expect(sql).toBe(
      'DELETE FROM "DB_TEST"."T_ACCOUNT" WHERE "fcreate_time" = TO_DATE(\'2024-06-26 15:37:00\', \'YYYY-MM-DD HH24:MI:SS\');'
    );
  });

  it('INSERT 用列信息识别日期列', () => {
    const columns = [
      { name: 'fid', type: 'NUMBER(10)' },
      { name: 'fcreate_time', type: 'DATE(7)' }
    ];
    const sql = generateInsertSQL(
      'oracle', 'T_ACCOUNT',
      { fid: 2, fcreate_time: '2024-06-26 15:37:00' },
      dbService, columns, 'DB_TEST'
    );
    expect(sql).toBe(
      'INSERT INTO "DB_TEST"."T_ACCOUNT" ("fid", "fcreate_time") VALUES (2, TO_DATE(\'2024-06-26 15:37:00\', \'YYYY-MM-DD HH24:MI:SS\'));'
    );
  });

  it('没有列类型时退回旧行为（兼容其它调用方）', () => {
    const sql = generateUpdateSQL(
      'oracle', 'T_ACCOUNT', { fcreate_time: '2024-06-26 15:37:00' },
      { fid: 1 }, dbService, 'DB_TEST'
    );
    expect(sql).toContain('"fcreate_time" = \'2024-06-26 15:37:00\'');
  });
});
