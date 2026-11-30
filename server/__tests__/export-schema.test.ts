import { describe, expect, it } from 'vitest';
import { MySQLService } from '../service/database/mysql.service';
import { PostgreSQLService } from '../service/database/postgres.service';
import { SAPHANADatabaseService } from '../service/database/sap.service';
import { CockroachDBService } from '../service/database/cockroachdb.service';
import { SQLiteService } from '../service/database/sqlite.service';
import { SQLServerService } from '../service/database/mssql.service';
import { OracleService } from '../service/database/oracle.service';

const columns = [
  { name: 'id', type: 'int', nullable: false, defaultValue: null, isPrimary: true, isAutoIncrement: true },
  { name: 'name', type: 'varchar(50)', nullable: true, defaultValue: null },
  { name: 'created_at', type: 'datetime', nullable: false, defaultValue: 'CURRENT_TIMESTAMP' }
];

function stubSchemaLookups(service: any, cols: any[] = columns): any {
  service.getTables = async () => [{ name: 'users' }];
  service.getColumns = async () => cols;
  service.getIndexes = async () => [];
  service.getForeignKeys = async () => [];
  return service;
}

/** 各方言 quoteIdentifier 形态不同：Oracle 转大写、SAP 加引号保留小写（HANA 引号即大小写敏感）、ClickHouse 用反引号 */
const hasIdentifier = (dialect: string, sql: string, name: string) =>
  sql.includes(dialect === 'oracle' ? name.toUpperCase() : name);

describe('exportSchema：各方言共用 emitCreateDdl 单一出口', () => {
  // ClickHouse 的 exportSchema 走 SHOW CREATE TABLE（引擎原生 DDL），不经 emitCreateDdl，不在矩阵内
  const cases: Array<[string, any]> = [
    ['mysql', new MySQLService()],
    ['postgres', new PostgreSQLService()],
    ['cockroachdb', new CockroachDBService()],
    ['sqlite', new SQLiteService()],
    ['oracle', new OracleService()],
    ['mssql', new SQLServerService()],
    ['sap', new SAPHANADatabaseService()]
  ];

  for (const [dialect, service] of cases) {
    it(`${dialect}: 无默认值的列返回 null 时不应崩溃，且不出 DEFAULT NULL / undefined`, async () => {
      const sql = await stubSchemaLookups(service).exportSchema({}, 'db');

      expect(hasIdentifier(dialect, sql, 'users')).toBe(true);
      expect(hasIdentifier(dialect, sql, 'name')).toBe(true);
      expect(sql).not.toContain('DEFAULT NULL');
      expect(sql).not.toContain('undefined');
      expect(sql).not.toContain('null');
    });
  }
});

describe('exportSchema：旧自拼实现的共知缺陷已修', () => {
  it('cockroachdb：复合主键为一条表级约束，而不是每列各写一个 PRIMARY KEY', async () => {
    const cols = [
      { name: 'a', type: 'int', nullable: false, isPrimary: true },
      { name: 'b', type: 'int', nullable: false, isPrimary: true }
    ];
    const sql = await stubSchemaLookups(new CockroachDBService(), cols).exportSchema({}, 'db');
    expect(sql.match(/PRIMARY KEY/g)?.length).toBe(1);
    expect(sql).toContain('PRIMARY KEY ("a", "b")');
  });

  it('sap：主键为显式命名约束（每列各写 PRIMARY KEY 在 HANA 是语法错误）', async () => {
    const cols = [
      { name: 'a', type: 'int', nullable: false, isPrimary: true },
      { name: 'b', type: 'int', nullable: false, isPrimary: true }
    ];
    const sql = await stubSchemaLookups(new SAPHANADatabaseService(), cols).exportSchema({}, 'db');
    expect(sql).toContain('CONSTRAINT "users_pkey" PRIMARY KEY ("a", "b")');
    expect(sql).not.toContain('IF NOT EXISTS'); // SAP 不支持
  });

  it('mysql：函数默认值与数字默认值不加引号，字符串默认值加引号', async () => {
    const cols = [
      { name: 'n', type: 'int', nullable: true, defaultValue: 5 },
      { name: 's', type: 'varchar(10)', nullable: true, defaultValue: 'abc' },
      { name: 't', type: 'datetime', nullable: true, defaultValue: 'CURRENT_TIMESTAMP' }
    ];
    const sql = await stubSchemaLookups(new MySQLService(), cols).exportSchema({}, 'db');
    expect(sql).toContain('`n` INT DEFAULT 5');
    expect(sql).toContain("`s` VARCHAR(10) DEFAULT 'abc'");
    expect(sql).toContain('`t` DATETIME DEFAULT CURRENT_TIMESTAMP');
    expect(sql).not.toContain("DEFAULT '5'");
    expect(sql).not.toContain("DEFAULT 'CURRENT_TIMESTAMP'");
  });

  it('mssql：getColumns 读回的 DEFAULT 约束定义 ((0)) / (getdate()) 不再被当字面量', async () => {
    const cols = [
      { name: 'id', type: 'int', nullable: false, defaultValue: null, isPrimary: true, isAutoIncrement: true },
      { name: 'n', type: 'int', nullable: true, defaultValue: '((0))' },
      { name: 't', type: 'datetime', nullable: true, defaultValue: '(getdate())' }
    ];
    const sql = await stubSchemaLookups(new SQLServerService(), cols).exportSchema({}, 'db');
    expect(sql).toContain('[n] INT DEFAULT 0');
    expect(sql).toContain('[t] DATETIME DEFAULT GETDATE()');
    expect(sql).not.toContain("DEFAULT '((0))'");
    expect(sql).not.toContain("DEFAULT '(getdate())'");
    expect(sql).not.toContain("DEFAULT 'DEFAULT'");
  });

  it('postgres：自增不再输出 int SERIAL，默认值 nextval 不加引号', async () => {
    const cols = [
      { name: 'id', type: 'integer', nullable: false, isPrimary: true, isAutoIncrement: true },
      { name: 'seq', type: 'integer', nullable: true, defaultValue: "nextval('s')" }
    ];
    const sql = await stubSchemaLookups(new PostgreSQLService(), cols).exportSchema({}, 'db');
    expect(sql).not.toMatch(/SERIAL/i);
    expect(sql).toContain('"id" INTEGER NOT NULL GENERATED ALWAYS AS IDENTITY');
    expect(sql).toContain('"seq" INTEGER DEFAULT NEXTVAL(\'S\')');
  });
});
