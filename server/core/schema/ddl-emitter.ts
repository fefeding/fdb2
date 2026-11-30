/**
 * 方言 DDL 生成器：ChangeSet → 各数据库的 DDL 语句序列。
 *
 * 与历史上"前端拼 SQL / 各方言 service 各自拼 ALTER"的关键差异：
 *   1. 单一出口——预览与执行共用 emitAlterDdl，天然"所见即所得"，
 *      杜绝旧实现里"前端预览 A、后端执行 B"的分叉；
 *   2. 渲染输入是 CanonicalColumn（defaultKind 三态 + effectiveAutoIncrement clamp），
 *      MySQL MODIFY 重建整列定义时不会把 DEFAULT '' / DEFAULT 0 写丢；
 *   3. MySQL 主键/自增的鸡蛋问题有确定性编排：
 *      去自增的 MODIFY → DROP PRIMARY KEY → ADD PRIMARY KEY → 其余列语句
 *      （AUTO_INCREMENT 列必须被索引；先 ADD PK 再 MODIFY 加自增）；
 *   4. SQLite rebuild 是纯函数：固定临时表名 + 先 DROP IF EXISTS，
 *      同一输入永远得到同一语句序列（可测试、可幂等重试）。
 *
 * 纯函数不变式：emitAlterDdl(kind, c, c) === []。
 */
import type {
  CanonicalColumn,
  CanonicalTable,
  DdlCapability,
  TableChangeSet
} from '../../model/ddl-spec';
import type { DialectKind } from '../dialect';
import { diffTable } from './diff';
import { typeParamDefault } from './type-defaults';
import { isEmptyChangeSet } from '../../model/ddl-spec';

// ---------------------------------------------------------------- 引用与转义

function quote(kind: DialectKind, name: string): string {
  const n = String(name);
  switch (kind) {
    case 'mysql':
      return '`' + n.replace(/`/g, '``') + '`';
    case 'clickhouse':
      // 与 CAPS 声明的 quoteStyle: 'backtick' 一致（ClickHouse 默认反引号）
      return '`' + n.replace(/`/g, '``') + '`';
    case 'mssql':
      return '[' + n.replace(/]/g, ']]') + ']';
    case 'oracle':
      // Oracle 未加引号的标识符默认大写；沿用前端既有行为统一大写
      return '"' + n.toUpperCase().replace(/"/g, '""') + '"';
    default:
      return '"' + n.replace(/"/g, '""') + '"';
  }
}

function esc(s: string): string {
  return String(s).replace(/'/g, "''");
}

// ---------------------------------------------------------------- 类型与默认值渲染

/**
 * ClickHouse 的数据类型名区分大小写（Int32 合法，INT32 会报 UNKNOWN_TYPE）。
 * canonical 化为了跨方言比较会把基础类型统一转大写，渲染 SQL 时必须按方言恢复规范写法。
 */
const CLICKHOUSE_TYPE_CASE: Record<string, string> = {
  INT8: 'Int8',
  UINT8: 'UInt8',
  INT16: 'Int16',
  UINT16: 'UInt16',
  INT32: 'Int32',
  UINT32: 'UInt32',
  INT64: 'Int64',
  UINT64: 'UInt64',
  FLOAT32: 'Float32',
  FLOAT64: 'Float64',
  DECIMAL: 'Decimal',
  STRING: 'String',
  FIXEDSTRING: 'FixedString',
  DATE: 'Date',
  DATETIME: 'DateTime',
  DATETIME64: 'DateTime64',
  BOOL: 'Bool',
  UUID: 'UUID',
  ARRAY: 'Array',
  MAP: 'Map',
  LOWCARDINALITY: 'LowCardinality'
};

function normalizeClickHouseType(type: string): string {
  const upper = type.toUpperCase();
  const exact = CLICKHOUSE_TYPE_CASE[upper];
  if (exact) return exact;
  // Array(String) / Map(String, UInt64) / LowCardinality(String) 等复合类型，
  // canonical 化会把非数字参数的整串原样保留，这里只替换其中的类型名。
  if (/[(']/.test(type)) {
    return type.replace(/\b[A-Za-z][A-Za-z0-9_]*\b/g, token => CLICKHOUSE_TYPE_CASE[token.toUpperCase()] ?? token);
  }
  return type;
}

/**
 * 跨方言类型映射。canonical 的 baseType 是「源库方言的大写类型名」，
 * 渲染到目标方言时必须翻译，否则 MySQL 的 TINYINT/DATETIME/VARCHAR 会原样
 * 漏进 Oracle，生成 ORA-00902/ORA-03076。集中在此，所有 CREATE/ALTER 出口共用。
 */
interface MappedType {
  baseType: string;
  length?: number;
  precision?: number;
  scale?: number;
}
interface TypeAlias {
  baseType: string;
  length?: number;
  precision?: number;
  scale?: number;
  /** 源类型参数对目标无意义（如 TEXT→CLOB），丢弃 */
  dropParams?: boolean;
}

const ORACLE_TYPES: Record<string, TypeAlias> = {
  VARCHAR: { baseType: 'VARCHAR2' },
  'CHARACTER VARYING': { baseType: 'VARCHAR2' },
  NVARCHAR: { baseType: 'NVARCHAR2' },
  'NATIONAL CHARACTER VARYING': { baseType: 'NVARCHAR2' },
  TINYINT: { baseType: 'NUMBER', precision: 3, scale: 0 },
  SMALLINT: { baseType: 'NUMBER', precision: 5, scale: 0 },
  MEDIUMINT: { baseType: 'NUMBER', precision: 7, scale: 0 },
  INT: { baseType: 'NUMBER', precision: 10, scale: 0 },
  INTEGER: { baseType: 'NUMBER', precision: 10, scale: 0 },
  BIGINT: { baseType: 'NUMBER', precision: 19, scale: 0 },
  SMALLSERIAL: { baseType: 'NUMBER', precision: 5, scale: 0 },
  SERIAL: { baseType: 'NUMBER', precision: 10, scale: 0 },
  BIGSERIAL: { baseType: 'NUMBER', precision: 19, scale: 0 },
  BOOLEAN: { baseType: 'NUMBER', precision: 1, scale: 0 },
  BOOL: { baseType: 'NUMBER', precision: 1, scale: 0 },
  BIT: { baseType: 'NUMBER', precision: 1, scale: 0 },
  DATETIME: { baseType: 'DATE', dropParams: true },
  UUID: { baseType: 'VARCHAR2', length: 36 },
  JSON: { baseType: 'CLOB', dropParams: true },
  TINYTEXT: { baseType: 'CLOB', dropParams: true },
  TEXT: { baseType: 'CLOB', dropParams: true },
  MEDIUMTEXT: { baseType: 'CLOB', dropParams: true },
  LONGTEXT: { baseType: 'CLOB', dropParams: true },
  CLOB: { baseType: 'CLOB', dropParams: true },
  BINARY: { baseType: 'BLOB', dropParams: true },
  VARBINARY: { baseType: 'BLOB', dropParams: true },
  TINYBLOB: { baseType: 'BLOB', dropParams: true },
  BLOB: { baseType: 'BLOB', dropParams: true },
  MEDIUMBLOB: { baseType: 'BLOB', dropParams: true },
  LONGBLOB: { baseType: 'BLOB', dropParams: true },
  BYTEA: { baseType: 'BLOB', dropParams: true },
  'DOUBLE PRECISION': { baseType: 'NUMBER' }
};

const PG_TYPES: Record<string, TypeAlias> = {
  VARCHAR2: { baseType: 'VARCHAR' },
  NVARCHAR2: { baseType: 'VARCHAR' },
  NUMBER: { baseType: 'NUMERIC' },
  TINYINT: { baseType: 'SMALLINT' },
  MEDIUMINT: { baseType: 'INTEGER' },
  'INT UNSIGNED': { baseType: 'INTEGER' },
  'BIGINT UNSIGNED': { baseType: 'BIGINT' },
  DATETIME: { baseType: 'TIMESTAMP', dropParams: true },
  DATETIME2: { baseType: 'TIMESTAMP' },
  SMALLSERIAL: { baseType: 'SMALLINT', dropParams: true },
  SERIAL: { baseType: 'INTEGER', dropParams: true },
  BIGSERIAL: { baseType: 'BIGINT', dropParams: true },
  TINYTEXT: { baseType: 'TEXT', dropParams: true },
  MEDIUMTEXT: { baseType: 'TEXT', dropParams: true },
  LONGTEXT: { baseType: 'TEXT', dropParams: true },
  CLOB: { baseType: 'TEXT', dropParams: true },
  BINARY: { baseType: 'BYTEA', dropParams: true },
  VARBINARY: { baseType: 'BYTEA', dropParams: true },
  TINYBLOB: { baseType: 'BYTEA', dropParams: true },
  MEDIUMBLOB: { baseType: 'BYTEA', dropParams: true },
  LONGBLOB: { baseType: 'BYTEA', dropParams: true },
  BLOB: { baseType: 'BYTEA', dropParams: true }
};

const MSSQL_TYPES: Record<string, TypeAlias> = {
  VARCHAR2: { baseType: 'VARCHAR' },
  NVARCHAR2: { baseType: 'NVARCHAR' },
  NUMBER: { baseType: 'NUMERIC' },
  MEDIUMINT: { baseType: 'INT' },
  'INT UNSIGNED': { baseType: 'BIGINT' },
  'BIGINT UNSIGNED': { baseType: 'BIGINT' },
  BOOLEAN: { baseType: 'BIT', dropParams: true },
  BOOL: { baseType: 'BIT', dropParams: true },
  SMALLSERIAL: { baseType: 'SMALLINT', dropParams: true },
  SERIAL: { baseType: 'INT', dropParams: true },
  BIGSERIAL: { baseType: 'BIGINT', dropParams: true },
  TINYTEXT: { baseType: 'VARCHAR(MAX)', dropParams: true },
  TEXT: { baseType: 'VARCHAR(MAX)', dropParams: true },
  MEDIUMTEXT: { baseType: 'VARCHAR(MAX)', dropParams: true },
  LONGTEXT: { baseType: 'VARCHAR(MAX)', dropParams: true },
  CLOB: { baseType: 'VARCHAR(MAX)', dropParams: true },
  BINARY: { baseType: 'VARBINARY(MAX)', dropParams: true },
  VARBINARY: { baseType: 'VARBINARY(MAX)', dropParams: true },
  TINYBLOB: { baseType: 'VARBINARY(MAX)', dropParams: true },
  BLOB: { baseType: 'VARBINARY(MAX)', dropParams: true },
  MEDIUMBLOB: { baseType: 'VARBINARY(MAX)', dropParams: true },
  LONGBLOB: { baseType: 'VARBINARY(MAX)', dropParams: true },
  BYTEA: { baseType: 'VARBINARY(MAX)', dropParams: true },
  'DOUBLE PRECISION': { baseType: 'FLOAT' }
};

const MYSQL_TYPES: Record<string, TypeAlias> = {
  VARCHAR2: { baseType: 'VARCHAR' },
  NVARCHAR2: { baseType: 'VARCHAR' },
  NUMBER: { baseType: 'DECIMAL' },
  BOOLEAN: { baseType: 'TINYINT', length: 1 },
  BOOL: { baseType: 'TINYINT', length: 1 },
  SMALLSERIAL: { baseType: 'SMALLINT', dropParams: true },
  SERIAL: { baseType: 'INT', dropParams: true },
  BIGSERIAL: { baseType: 'BIGINT', dropParams: true },
  UUID: { baseType: 'CHAR', length: 36 },
  CLOB: { baseType: 'LONGTEXT', dropParams: true },
  BYTEA: { baseType: 'BLOB', dropParams: true },
  'DOUBLE PRECISION': { baseType: 'DOUBLE' }
};

const SQLITE_TYPES: Record<string, TypeAlias> = {
  VARCHAR2: { baseType: 'VARCHAR' },
  NVARCHAR2: { baseType: 'VARCHAR' },
  NUMBER: { baseType: 'NUMERIC' },
  BOOLEAN: { baseType: 'INTEGER', dropParams: true },
  BOOL: { baseType: 'INTEGER', dropParams: true },
  SMALLSERIAL: { baseType: 'INTEGER', dropParams: true },
  SERIAL: { baseType: 'INTEGER', dropParams: true },
  BIGSERIAL: { baseType: 'INTEGER', dropParams: true }
};

const CLICKHOUSE_TYPES: Record<string, TypeAlias> = {
  VARCHAR: { baseType: 'String', dropParams: true },
  'CHARACTER VARYING': { baseType: 'String', dropParams: true },
  CHAR: { baseType: 'String', dropParams: true },
  NVARCHAR: { baseType: 'String', dropParams: true },
  TEXT: { baseType: 'String', dropParams: true },
  LONGTEXT: { baseType: 'String', dropParams: true },
  MEDIUMTEXT: { baseType: 'String', dropParams: true },
  TINYTEXT: { baseType: 'String', dropParams: true },
  STRING: { baseType: 'String', dropParams: true },
  CLOB: { baseType: 'String', dropParams: true },
  TINYINT: { baseType: 'Int8', dropParams: true },
  SMALLINT: { baseType: 'Int16', dropParams: true },
  MEDIUMINT: { baseType: 'Int32', dropParams: true },
  INT: { baseType: 'Int32', dropParams: true },
  INTEGER: { baseType: 'Int32', dropParams: true },
  BIGINT: { baseType: 'Int64', dropParams: true },
  SMALLSERIAL: { baseType: 'Int16', dropParams: true },
  SERIAL: { baseType: 'Int32', dropParams: true },
  BIGSERIAL: { baseType: 'Int64', dropParams: true },
  BOOLEAN: { baseType: 'Bool', dropParams: true },
  BOOL: { baseType: 'Bool', dropParams: true },
  DATETIME: { baseType: 'DateTime', dropParams: true },
  TIMESTAMP: { baseType: 'DateTime', dropParams: true },
  NUMBER: { baseType: 'Decimal' },
  NUMERIC: { baseType: 'Decimal' },
  DECIMAL: { baseType: 'Decimal' },
  REAL: { baseType: 'Float32', dropParams: true },
  FLOAT: { baseType: 'Float64', dropParams: true },
  DOUBLE: { baseType: 'Float64', dropParams: true },
  'DOUBLE PRECISION': { baseType: 'Float64', dropParams: true },
  BINARY: { baseType: 'String', dropParams: true },
  VARBINARY: { baseType: 'String', dropParams: true },
  BLOB: { baseType: 'String', dropParams: true },
  BYTEA: { baseType: 'String', dropParams: true }
};

const SAP_TYPES: Record<string, TypeAlias> = {
  VARCHAR2: { baseType: 'VARCHAR' },
  NVARCHAR2: { baseType: 'NVARCHAR' },
  NUMBER: { baseType: 'DECIMAL' },
  MEDIUMINT: { baseType: 'INTEGER' },
  'INT UNSIGNED': { baseType: 'BIGINT' },
  BOOLEAN: { baseType: 'BOOLEAN', dropParams: true },
  BOOL: { baseType: 'BOOLEAN', dropParams: true },
  SMALLSERIAL: { baseType: 'SMALLINT', dropParams: true },
  SERIAL: { baseType: 'INTEGER', dropParams: true },
  BIGSERIAL: { baseType: 'BIGINT', dropParams: true },
  DATETIME: { baseType: 'TIMESTAMP', dropParams: true },
  TINYTEXT: { baseType: 'CLOB', dropParams: true },
  TEXT: { baseType: 'CLOB', dropParams: true },
  MEDIUMTEXT: { baseType: 'CLOB', dropParams: true },
  LONGTEXT: { baseType: 'CLOB', dropParams: true },
  BINARY: { baseType: 'BLOB', dropParams: true },
  VARBINARY: { baseType: 'BLOB', dropParams: true },
  BYTEA: { baseType: 'BLOB', dropParams: true }
};

const TYPE_ALIASES: Record<DialectKind, Record<string, TypeAlias>> = {
  mysql: MYSQL_TYPES,
  postgres: PG_TYPES,
  cockroachdb: PG_TYPES,
  sqlite: SQLITE_TYPES,
  oracle: ORACLE_TYPES,
  mssql: MSSQL_TYPES,
  mongodb: {},
  sap: SAP_TYPES,
  clickhouse: CLICKHOUSE_TYPES
};

function mapTypeToDialect(col: CanonicalColumn, kind: DialectKind): MappedType {
  // canonicalizeType 对含非数字参数的整串（ENUM('a','b')）原样保留；
  // ClickHouse 例外：需要把 ARRAY(STRING) 规范成 Array(String)。
  if (/[(']/.test(col.baseType)) {
    return { baseType: kind === 'clickhouse' ? normalizeClickHouseType(col.baseType) : col.baseType };
  }
  const upper = kind === 'clickhouse' ? normalizeClickHouseType(col.baseType).toUpperCase() : col.baseType.toUpperCase();
  const alias = TYPE_ALIASES[kind]?.[upper];
  if (!alias) {
    return {
      baseType: kind === 'clickhouse' ? normalizeClickHouseType(col.baseType) : upper,
      length: col.length,
      precision: col.precision,
      scale: col.scale
    };
  }
  if (alias.dropParams) {
    return {
      baseType: alias.baseType,
      length: alias.length,
      precision: alias.precision,
      scale: alias.scale
    };
  }
  return {
    baseType: alias.baseType,
    length: col.length ?? alias.length,
    precision: col.precision ?? alias.precision,
    scale: col.scale ?? alias.scale
  };
}

/**
 * CanonicalColumn → 目标方言合法类型串。
 * 先做跨方言类型翻译，再补「缺参即非法」的默认参数（type-defaults）。
 */
export function renderType(col: CanonicalColumn, kind: DialectKind): string {
  const mapped = mapTypeToDialect(col, kind);
  const baseType = mapped.baseType;
  if (/[(']/.test(baseType)) return baseType; // VARCHAR(MAX) / Array(String) 等整串

  let length = mapped.length;
  let precision = mapped.precision;
  let scale = mapped.scale;

  // 三项都没指定时才套默认；已填任意一项即尊重用户显式输入
  if (length === undefined && precision === undefined && scale === undefined) {
    const d = typeParamDefault(kind, baseType);
    if (d) {
      if (d.length !== undefined) length = d.length;
      if (d.precision !== undefined) precision = d.precision;
      if (d.scale !== undefined) scale = d.scale;
    }
  }

  if (precision !== undefined && scale !== undefined) {
    return `${baseType}(${precision},${scale})`;
  }
  if (precision !== undefined) return `${baseType}(${precision})`;
  if (length !== undefined) return `${baseType}(${length})`;
  return baseType;
}

function isBareLiteral(text: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(text);
}

const CURRENT_TIME_LITERALS = /^(CURRENT_TIMESTAMP(?:\(\d*\))?|CURRENT_DATE|NOW\(\)|GETDATE\(\)|SYSDATE(?:\(\))?|LOCALTIMESTAMP|TODAY\(\))$/i;

/** 把源方言的「当前时间」函数/PostgreSQL ::cast 翻译成目标方言可接受的默认值表达式 */
function mapDefaultExpression(kind: DialectKind, text: string, baseType: string): string {
  const raw = String(text).trim();
  // 'x'::character varying 在 PG 合法，跨库时剥离类型标注，只保留字面量
  const cast = /^('(?:[^']|'')*')::[A-Za-z][\w\s(),.\[\]]*$/.exec(raw);
  if (cast && kind !== 'postgres' && kind !== 'cockroachdb') return (cast[1] ?? '').replace(/''/g, "'");
  if (!CURRENT_TIME_LITERALS.test(raw)) return raw;

  switch (kind) {
    case 'oracle':
      // Oracle DATE 含到秒；TIMESTAMP 保留 CURRENT_TIMESTAMP（不带时区）
      return /^DATE$/i.test(baseType) ? 'SYSDATE' : 'CURRENT_TIMESTAMP';
    case 'mssql':
      return 'GETDATE()';
    case 'clickhouse':
      return 'now()';
    case 'mysql':
    case 'postgres':
    case 'cockroachdb':
    case 'sqlite':
    case 'sap':
      return 'CURRENT_TIMESTAMP';
    default:
      return raw;
  }
}

/**
 * 默认值的 DEFAULT 子句片段（不带 DEFAULT 关键字）；null 表示无默认值。
 * kind 必填：布尔/空串/当前时间函数在不同方言下写法不同。
 */
export function renderDefault(col: CanonicalColumn, kind: DialectKind): string | null {
  // NOT NULL 列上 DEFAULT NULL 无意义且部分方言直接拒绝
  if (col.defaultKind === 'null' && !col.nullable) return null;

  switch (col.defaultKind) {
    case 'none':
      return null;
    case 'null':
      return 'NULL';
    case 'expression':
      return mapDefaultExpression(kind, col.defaultText, mapTypeToDialect(col, kind).baseType);
    case 'literal': {
      const text = col.defaultText;
      // Oracle 把空串视为 NULL；NOT NULL 列上 DEFAULT '' 必然失败，宁可省略默认值
      if (kind === 'oracle' && text === '') return null;
      const up = text.toUpperCase();
      if (up === 'TRUE' || up === 'FALSE') {
        // MySQL/PG 接受 TRUE/FALSE；Oracle/MSSQL/SQLite/ClickHouse/HANA 用 1/0
        return kind === 'mysql' || kind === 'postgres' || kind === 'cockroachdb'
          ? up
          : up === 'TRUE' ? '1' : '0';
      }
      return isBareLiteral(text) ? text : `'${esc(text)}'`;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- 能力声明

const CAPS: Record<DialectKind, DdlCapability> = {
  mysql: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: true, renameColumn: true, alterPrimaryKey: true,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'backtick'
  },
  postgres: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: true, renameColumn: true, alterPrimaryKey: true,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'double'
  },
  cockroachdb: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: true, renameColumn: true, alterPrimaryKey: false,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'double'
  },
  sqlite: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: false, renameColumn: true,
    // SQLite 原生 ALTER 不支持改主键，但 alterStrategy='rebuild' 会整表重建，
    // 主键变更可以正确落地并保留数据 → 按真实能力声明为支持（旧值 false 会误禁 UI）
    alterPrimaryKey: true,
    tableComment: false, columnComment: false,
    alterStrategy: 'rebuild', quoteStyle: 'double'
  },
  oracle: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: true, renameColumn: true, alterPrimaryKey: true,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'double'
  },
  mssql: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    // 主键约束名由 SQL Server 自动生成（PK__<table>__<hash>），变更集里推不出来，
    // 但可以在生成语句前回查 sys.key_constraints 拿到真实名（见 getPrimaryKeyConstraintName）
    // → 声明为支持；确实定位不到时由 buildAlterPlan 报明确错误，而不是静默无语句
    alterColumn: true, renameColumn: true, alterPrimaryKey: true,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'bracket'
  },
  mongodb: {
    // 集合无模式：建集合走驱动原生调用（db.createCollection），不生成 CREATE TABLE SQL
    createTable: true, alterTable: false, dropTable: true, renameTable: false,
    alterColumn: false, renameColumn: false, alterPrimaryKey: false,
    tableComment: false, columnComment: false,
    alterStrategy: 'unsupported', quoteStyle: 'double',
    createStrategy: 'driver'
  },
  sap: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: true, renameColumn: true, alterPrimaryKey: true,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'double'
  },
  clickhouse: {
    createTable: true, alterTable: true, dropTable: true, renameTable: true,
    alterColumn: true, renameColumn: false, alterPrimaryKey: false,
    tableComment: true, columnComment: true,
    alterStrategy: 'native', quoteStyle: 'backtick'
  }
};

export function ddlCapabilities(kind: DialectKind): DdlCapability {
  // createStrategy 默认 sql，仅无模式方言（MongoDB）显式声明 driver
  return { createStrategy: 'sql', ...(CAPS[kind] ?? CAPS.mysql) };
}

/**
 * 生成 ALTER 所需的、无法从变更集推断的运行时信息。
 * mssqlPkConstraintName：SQL Server 主键约束名是自动生成的（PK__<table>__<hash>），
 * 必须回查系统表获得；缺失时 DROP CONSTRAINT 必然失败，由调用方先判为错误。
 * sapPkConstraintName：已有 SAP HANA 表的主键约束名可从 SYS.CONSTRAINTS 回查，
 * 优先于默认的 `<table>_pkey`（CREATE 使用该默认名）。
 */
export interface AlterDdlOptions {
  mssqlPkConstraintName?: string;
  /** mssql 列名 → 默认值约束真实名（DF__t__col__<hash>），删除默认值时必需 */
  mssqlDefaultConstraintNames?: Record<string, string>;
  sapPkConstraintName?: string;
  /** oracle schema 前缀（建表同一语义），ALTER/COMMENT 需限定 SCHEMA.TABLE */
  oracleSchema?: string;
}

// ---------------------------------------------------------------- ALTER 主入口

/**
 * 结构变更 DDL：内部完成 diff 并按方言渲染。
 * 语句顺序有语义（MySQL PK/AI 编排、SQLite rebuild），调用方必须按序执行。
 */
export function emitAlterDdl(
  kind: DialectKind,
  original: CanonicalTable,
  desired: CanonicalTable,
  opts?: AlterDdlOptions
): string[] {
  if (CAPS[kind]?.alterStrategy === 'unsupported') return [];
  const cs = diffTable(original, desired);
  if (isEmptyChangeSet(cs)) return []; // SQLite rebuild 等策略下"未修改"绝不能触发重建
  switch (kind) {
    case 'mysql':
      return emitMysqlAlter(cs, desired);
    case 'postgres':
    case 'cockroachdb':
      return emitPgAlter(kind, cs, desired);
    case 'sqlite':
      // 对齐旧实现：仅新增列时走 ADD COLUMN 快速路径，避免整表重建拷贝数据
      if (cs.added.length > 0 && cs.renamed.length === 0 && cs.modified.length === 0 &&
          cs.dropped.length === 0 && !cs.primaryKey && !cs.rename && !cs.comment && !cs.orderChanged) {
        return cs.added.map((col) => {
          let def = `${quote('sqlite', col.name)} ${renderType(col, 'sqlite')}`;
          if (!col.nullable) def += ' NOT NULL';
          const dv = renderDefault(col, 'sqlite');
          if (dv !== null) def += ` DEFAULT ${dv}`;
          return `ALTER TABLE ${quote('sqlite', desired.name)} ADD COLUMN ${def}`;
        });
      }
      return emitSqliteRebuild(original, desired, cs);
    case 'oracle':
      return emitOracleAlter(cs, desired, opts?.oracleSchema);
    case 'mssql':
      return emitMssqlAlter(cs, desired, opts?.mssqlPkConstraintName, opts?.mssqlDefaultConstraintNames);
    case 'sap':
      return emitSapAlter(cs, desired, opts?.sapPkConstraintName);
    case 'clickhouse':
      return emitClickHouseAlter(cs, desired);
    default:
      return [];
  }
}

/**
 * 表名等价判断：按方言的大小写语义比较。
 * PG/CockroachDB 会把裸标识符落成小写、Oracle/SAP 落成大写、SQLite/MSSQL 一般不敏感，
 * 只有 ClickHouse/MongoDB 的标识符严格区分大小写——统一用 === 会漏判（PG 下 `Users` 与 `users` 冲突）。
 */
export function tableNameEquals(kind: DialectKind, a: string, b: string): boolean {
  if (a === b) return true;
  if (kind === 'clickhouse' || kind === 'mongodb') return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// ---------------------------------------------------------------- CREATE TABLE

/** emitCreateDdl 的可选参数 */
export interface EmitCreateOptions {
  /** 输出 CREATE TABLE IF NOT EXISTS（导出/同步场景） */
  ifNotExists?: boolean;
  /** mssql 三段名前缀（数据库名）——对齐方言 createTable 的 [db].[dbo].[table] 行为 */
  mssqlDatabase?: string;
  /**
   * oracle schema 前缀——Oracle 的"数据库"节点实际是 schema（getDatabases 返回用户列表），
   * 建表/改表需限定 SCHEMA.TABLE 才会落到当前 schema，否则建到登录账号自己的 schema 下
   */
  oracleSchema?: string;
  /** clickhouse 表引擎（默认 MergeTree） */
  engine?: string;
  /** clickhouse 数据库前缀（syncTable 目标库限定） */
  clickhouseDatabase?: string;
  /** 表名覆盖（SQLite rebuild 复用同一渲染，固定临时表名） */
  tableNameOverride?: string;
}

/**
 * 建表 DDL：所有运行时建表（前端创建表 / syncTable 方言 createTable / SQLite rebuild 临时表）
 * 的单一出口。输入 CanonicalTable（经 canonicalizeTableSpec / canonicalizeTableEntity 投影），
 * 方言差异集中在此——顺带修复旧方言 createTable 的共知缺陷：
 *   - PG/CRDB 曾输出 `"col" int SERIAL` 与内联 `COMMENT`（均为语法错误）；
 *   - SQLite 曾丢失主键、AUTOINCREMENT 脱离 PRIMARY KEY 单独输出；
 *   - 默认值用 `if (defaultValue)` 假值兜底（DEFAULT 0 丢失）且一律加引号（`DEFAULT '5'`）。
 */
export function emitCreateDdl(
  kind: DialectKind,
  table: CanonicalTable,
  opts: EmitCreateOptions = {}
): string[] {
  const name = opts.tableNameOverride ?? table.name;
  const ine = opts.ifNotExists ? ' IF NOT EXISTS' : '';
  switch (kind) {
    case 'mysql':
      return [emitMysqlCreate(table, name, ine)];
    case 'postgres':
    case 'cockroachdb':
      return emitPgCreate(kind, table, name, ine);
    case 'sqlite':
      return [emitSqliteCreate(name, ine, table)];
    case 'oracle':
      return emitOracleCreate(table, name, ine, opts.oracleSchema);
    case 'mssql':
      return emitMssqlCreate(table, name, ine, opts.mssqlDatabase);
    case 'clickhouse':
      return [emitClickhouseCreate(table, name, ine, opts.engine ?? 'MergeTree', opts.clickhouseDatabase)];
    case 'sap':
      return [emitSapCreate(table, name)];
    default:
      // 无模式方言（MongoDB）由调用方按 caps.createStrategy==='driver' 提前分流到驱动路径，不会到达这里
      return [];
  }
}

function emitMysqlCreate(table: CanonicalTable, name: string, ine: string): string {
  const q = (n: string) => quote('mysql', n);
  const defs = table.columns.map((col) => mysqlColumnDef('mysql', col));
  if (table.primaryKey.length > 0) {
    defs.push(`PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  }
  // 表选项对齐旧前端 create 行为：InnoDB + utf8mb4（方言旧版缺失引擎项）
  let sql = `CREATE TABLE${ine} ${q(name)} (\n  ${defs.join(',\n  ')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
  if (table.comment) sql += ` COMMENT='${esc(table.comment)}'`;
  return sql;
}

/** PG/CRDB 列定义（CREATE 与 ALTER ADD COLUMN 共用） */
function pgColumnDef(kind: DialectKind, col: CanonicalColumn): string {
  const q = (n: string) => quote(kind, n);
  let def = `${q(col.name)} ${renderType(col, kind)}`;
  if (!col.nullable) def += ' NOT NULL';
  const dv = renderDefault(col, kind);
  if (dv !== null) def += ` DEFAULT ${dv}`;
  if (col.effectiveAutoIncrement && !/SERIAL/i.test(renderType(col, kind))) {
    def += ' GENERATED ALWAYS AS IDENTITY';
  }
  return def;
}

function emitPgCreate(kind: DialectKind, table: CanonicalTable, name: string, ine: string): string[] {
  const q = (n: string) => quote(kind, n);
  const defs = table.columns.map((col) => pgColumnDef(kind, col));
  if (table.primaryKey.length > 0) {
    defs.push(`PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  }
  const out = [`CREATE TABLE${ine} ${q(name)} (\n  ${defs.join(',\n  ')}\n)`];
  if (table.comment) out.push(`COMMENT ON TABLE ${q(name)} IS '${esc(table.comment)}'`);
  for (const col of table.columns) {
    if (col.comment) out.push(`COMMENT ON COLUMN ${q(name)}.${q(col.name)} IS '${esc(col.comment)}'`);
  }
  return out;
}

function emitSqliteCreate(name: string, ine: string, table: CanonicalTable): string {
  const q = (n: string) => quote('sqlite', n);
  // 单列主键内联（INTEGER PRIMARY KEY AUTOINCREMENT 隐式 rowid 主键）；多列用表级约束
  const singlePk = table.primaryKey.length === 1 ? table.primaryKey[0]! : null;
  const defs = table.columns.map((col) => {
    // SQLite 的 AUTOINCREMENT 要求列类型字面为 INTEGER（INT/BIGINT 均不合法）
    const isRowidPk = singlePk === col.name && col.effectiveAutoIncrement;
    const type = isRowidPk ? 'INTEGER' : renderType(col, 'sqlite');
    let def = `${q(col.name)} ${type}`;
    if (!col.nullable) def += ' NOT NULL';
    const dv = renderDefault(col, 'sqlite');
    if (dv !== null) def += ` DEFAULT ${dv}`;
    if (singlePk === col.name) {
      def += col.effectiveAutoIncrement ? ' PRIMARY KEY AUTOINCREMENT' : ' PRIMARY KEY';
    }
    return def;
  });
  if (!singlePk && table.primaryKey.length > 0) {
    defs.push(`PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  }
  return `CREATE TABLE${ine} ${q(name)} (\n  ${defs.join(',\n  ')}\n)`;
}

/** Oracle 表名限定符：有 schema 时输出 "SCHEMA"."TABLE"，否则仅 "TABLE"（落到登录账号自己的 schema） */
function oracleTableRef(table: string, schema?: string): string {
  return schema ? `${quote('oracle', schema)}.${quote('oracle', table)}` : quote('oracle', table);
}

function emitOracleCreate(table: CanonicalTable, name: string, ine: string, schema?: string): string[] {
  const q = (n: string) => quote('oracle', n);
  const tq = (n: string) => oracleTableRef(n, schema);
  const defs = table.columns.map((col) => oracleColumnDef(col));
  if (table.primaryKey.length > 0) {
    // 与 emitOracleAlter 的 DROP/ADD CONSTRAINT 使用同名约束，避免后续改主键时报 ORA-02443
    defs.push(`CONSTRAINT ${q(`${name}_pkey`)} PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  }
  const out = [`CREATE TABLE${ine} ${tq(name)} (\n  ${defs.join(',\n  ')}\n)`];
  if (table.comment) out.push(`COMMENT ON TABLE ${tq(name)} IS '${esc(table.comment)}'`);
  for (const col of table.columns) {
    if (col.comment) out.push(`COMMENT ON COLUMN ${tq(name)}.${q(col.name)} IS '${esc(col.comment)}'`);
  }
  return out;
}

function emitMssqlCreate(
  table: CanonicalTable,
  name: string,
  ine: string,
  mssqlDatabase?: string
): string[] {
  const q = (n: string) => quote('mssql', n);
  const qualified = mssqlDatabase ? `[${mssqlDatabase}].[dbo].${q(name)}` : q(name);
  const defs = table.columns.map((col) => {
    let def = `${q(col.name)} ${renderType(col, 'mssql')}`;
    if (!col.nullable) def += ' NOT NULL';
    const dv = renderDefault(col, 'mssql');
    if (dv !== null) def += ` DEFAULT ${dv}`;
    if (col.effectiveAutoIncrement) def += ' IDENTITY(1,1)';
    return def;
  });
  if (table.primaryKey.length > 0) {
    defs.push(`PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  }
  const out = [`CREATE TABLE${ine} ${qualified} (\n  ${defs.join(',\n  ')}\n)`];
  if (table.comment) out.push(mssqlTableComment(name, table.comment));
  for (const col of table.columns) {
    if (col.comment) out.push(mssqlColumnComment(name, col.name, col.comment));
  }
  return out;
}

function mssqlTableComment(table: string, comment: string): string {
  // 幂等：sp_addextendedproperty 在属性已存在时会报错（"Property already exists"）。
  // 改表时若表注释未变，diff 仍会因"原始态读不到注释"而重复下发，故先条件删除再添加。
  return (
    `IF EXISTS (SELECT 1 FROM sys.extended_properties ep JOIN sys.objects o ON o.object_id = ep.major_id ` +
    `WHERE ep.name = N'MS_Description' AND o.name = N'${esc(table)}' AND o.type = N'U') ` +
    `EXEC sp_dropextendedproperty @name = N'MS_Description', @level0type = N'SCHEMA', @level0name = N'dbo', ` +
    `@level1type = N'TABLE', @level1name = N'${esc(table)}';\n` +
    `EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'${esc(comment)}', ` +
    `@level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'${esc(table)}'`
  );
}

function emitClickhouseCreate(
  table: CanonicalTable,
  name: string,
  ine: string,
  engine: string,
  database?: string
): string {
  const q = (n: string) => quote('clickhouse', n);
  const tableRef = database ? `${q(database)}.${q(name)}` : q(name);
  const defs = table.columns.map((col) => {
    // ClickHouse 的可空性由 Nullable(...) 表达，裸类型即不可空；
    // 不能同时写 NOT NULL（与 Nullable 冲突且是 no-op）。已是 Nullable(...) 的不重复包装。
    const base = renderType(col, 'clickhouse');
    const type = col.nullable && !/^Nullable\(/i.test(base) ? `Nullable(${base})` : base;
    let def = `${q(col.name)} ${type}`;
    const dv = renderDefault(col, 'clickhouse');
    if (dv !== null) def += ` DEFAULT ${dv}`;
    if (col.comment) def += ` COMMENT '${esc(col.comment)}'`;
    return def;
  });
  // ClickHouse 的主键语义必须落在 ENGINE 之后的 ORDER BY（主键默认即排序键）
  let sql = `CREATE TABLE${ine} ${tableRef} (\n  ${defs.join(',\n  ')}\n) ENGINE = ${engine}`;
  sql += table.primaryKey.length > 0
    ? ` ORDER BY (${table.primaryKey.map(q).join(', ')})`
    : ' ORDER BY tuple()';
  if (table.comment) sql += ` COMMENT '${esc(table.comment)}'`;
  return sql;
}

/** SAP HANA：CREATE COLUMN TABLE（方言 createTable 既有形态，含内联 COMMENT 与 IDENTITY） */
function emitSapCreate(table: CanonicalTable, name: string): string {
  const q = (n: string) => quote('sap', n);
  const defs = table.columns.map((col) => {
    let def = `${q(col.name)} ${renderType(col, 'sap')}`;
    if (!col.nullable) def += ' NOT NULL';
    const dv = renderDefault(col, 'sap');
    if (dv !== null) def += ` DEFAULT ${dv}`;
    if (col.effectiveAutoIncrement) def += ' GENERATED BY DEFAULT AS IDENTITY';
    if (col.comment) def += ` COMMENT '${esc(col.comment)}'`;
    return def;
  });
  if (table.primaryKey.length > 0) {
    // 与 ALTER 的 DROP/ADD CONSTRAINT 对称：显式命名约束，后续改主键可直接按同名回查
    defs.push(`CONSTRAINT ${q(`${name}_pkey`)} PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  }
  // 表注释为 HANA 的表级 COMMENT 后缀（对齐旧方言 createTable 行为）
  let sql = `CREATE COLUMN TABLE ${q(name)} (\n  ${defs.join(',\n  ')}\n)`;
  if (table.comment) sql += ` COMMENT '${esc(table.comment)}'`;
  return sql;
}

/**
 * SAP HANA 原生 ALTER。与 CREATE COLUMN TABLE 保持同一套类型/默认值渲染，
 * HANA 的列定义变更统一使用 ALTER TABLE ... ALTER (...)，主键用命名约束。
 * 注意：HANA 不支持在 ALTER 中切换 IDENTITY 属性——新增列保留 IDENTITY；
 * 已有自增列只下发 COMMENT ON COLUMN，type/nullable/default/autoIncrement 等
 * 非注释变化跳过破坏性 ALTER TABLE ... ALTER (...)，避免丢掉或拒绝修改 IDENTITY。
 */
function emitSapAlter(
  cs: TableChangeSet,
  desired: CanonicalTable,
  pkConstraintName?: string
): string[] {
  const q = (n: string) => quote('sap', n);
  const out: string[] = [];
  const byName = new Map(desired.columns.map((c) => [c.name, c]));
  const table = cs.rename ? cs.rename.from : desired.name;

  if (cs.comment) {
    out.push(`COMMENT ON TABLE ${q(table)} IS '${esc(cs.comment.to)}'`);
  }

  const columnDef = (col: CanonicalColumn, includeAutoIncrement: boolean): string => {
    let def = `${q(col.name)} ${renderType(col, 'sap')}`;
    const dv = renderDefault(col, 'sap');
    if (!col.nullable) def += ' NOT NULL';
    if (dv !== null) def += ` DEFAULT ${dv}`;
    if (includeAutoIncrement && col.effectiveAutoIncrement) {
      def += ' GENERATED BY DEFAULT AS IDENTITY';
    }
    return def;
  };

  for (const r of cs.renamed) {
    out.push(`ALTER TABLE ${q(table)} RENAME COLUMN ${q(r.from)} TO ${q(r.to)}`);
    const after = byName.get(r.to);
    if (after && r.definitionChanged) {
      // 自增列不能通过 ALTER 重建列定义；注释是可独立下发的，非注释属性只能跳过
      if (!after.effectiveAutoIncrement) {
        out.push(`ALTER TABLE ${q(table)} ALTER (${columnDef(after, false)})`);
      }
      if (r.modifiedFields.includes('comment')) {
        out.push(`COMMENT ON COLUMN ${q(table)}.${q(after.name)} IS '${esc(after.comment)}'`);
      }
    }
  }

  for (const col of cs.added) {
    out.push(`ALTER TABLE ${q(table)} ADD (${columnDef(col, true)})`);
    if (col.comment) {
      out.push(`COMMENT ON COLUMN ${q(table)}.${q(col.name)} IS '${esc(col.comment)}'`);
    }
  }

  for (const m of cs.modified) {
    // before/after 任一侧带 IDENTITY 都不能走 ALTER：HANA 不支持在该语句中增删 IDENTITY
    if (!m.after.effectiveAutoIncrement && !m.before.effectiveAutoIncrement) {
      out.push(`ALTER TABLE ${q(table)} ALTER (${columnDef(m.after, false)})`);
    }
    if (m.fields.includes('comment')) {
      out.push(`COMMENT ON COLUMN ${q(table)}.${q(m.after.name)} IS '${esc(m.after.comment)}'`);
    }
  }

  for (const name of cs.dropped) {
    out.push(`ALTER TABLE ${q(table)} DROP COLUMN ${q(name)}`);
  }

  if (cs.primaryKey) {
    const constraint = q(pkConstraintName || `${table}_pkey`);
    if (cs.primaryKey.from.length > 0) out.push(`ALTER TABLE ${q(table)} DROP CONSTRAINT ${constraint}`);
    if (cs.primaryKey.to.length > 0) {
      out.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${constraint} PRIMARY KEY (${cs.primaryKey.to.map(q).join(', ')})`);
    }
  }

  if (cs.rename) {
    out.push(`RENAME TABLE ${q(cs.rename.from)} TO ${q(cs.rename.to)}`);
  }
  return out;
}

// ---------------------------------------------------------------- MySQL

/** 整列定义（CREATE / CHANGE COLUMN / MODIFY COLUMN 共用） */
function mysqlColumnDef(kind: DialectKind, col: CanonicalColumn): string {
  let def = `${quote(kind, col.name)} ${renderType(col, kind)}`;
  if (!col.nullable) def += ' NOT NULL';
  const dv = renderDefault(col, kind);
  if (dv !== null) def += ` DEFAULT ${dv}`;
  if (col.effectiveAutoIncrement) def += ' AUTO_INCREMENT';
  if (col.comment) def += ` COMMENT '${esc(col.comment)}'`;
  return def;
}

function emitMysqlAlter(cs: TableChangeSet, desired: CanonicalTable): string[] {
  const q = (n: string) => quote('mysql', n);
  const out: string[] = [];
  const byName = new Map(desired.columns.map((c) => [c.name, c]));
  const table = cs.rename ? cs.rename.from : desired.name;

  const newPkSet = new Set(cs.primaryKey ? cs.primaryKey.to : desired.primaryKey);

  // ---- 1) 去自增：MySQL 的 AUTO_INCREMENT 列"必须是一个键"。
  // 主键被替换/删除前必须先降级，否则随后的 DROP PRIMARY KEY 会让表出现
  //「无主键 + 仍有自增列」的中间态 → ER_WRONG_AUTO_KEY (1075)。
  const downgraded = new Set<string>();
  const downgrade = (col: CanonicalColumn) => {
    if (downgraded.has(col.name)) return;
    downgraded.add(col.name);
    out.push(`ALTER TABLE ${q(table)} MODIFY COLUMN ${mysqlColumnDef('mysql', { ...col, effectiveAutoIncrement: false })}`);
  };
  for (const m of cs.modified) {
    if (m.before.effectiveAutoIncrement && !m.after.effectiveAutoIncrement) downgrade(m.after);
  }
  // 兜底：目标态仍标自增却不在新主键中的列（UI 已禁止，直传 spec 时可能发生）
  if (cs.primaryKey) {
    for (const col of desired.columns) {
      if (col.effectiveAutoIncrement && !newPkSet.has(col.name)) downgrade(col);
    }
  }

  // ---- 2) 新增列（先于主键变更：新主键可能包含这些列）。
  // 自增单独延后：ADD COLUMN 时键还不存在，带 AUTO_INCREMENT 同样触发 ER_WRONG_AUTO_KEY。
  for (const col of cs.added) {
    out.push(`ALTER TABLE ${q(table)} ADD COLUMN ${mysqlColumnDef('mysql', { ...col, effectiveAutoIncrement: false })}`);
  }
  const addedNeedAi = new Set(cs.added.filter((c) => c.effectiveAutoIncrement).map((c) => c.name));

  // ---- 3) 主键变更：DROP 与 ADD 必须合并进同一条 ALTER 语句。
  // 拆成两条时第一条执行完表处于无主键中间态，若表上仍有自增列即报错。
  if (cs.primaryKey) {
    const parts: string[] = [];
    if (cs.primaryKey.from.length > 0) parts.push('DROP PRIMARY KEY');
    if (cs.primaryKey.to.length > 0) {
      parts.push(`ADD PRIMARY KEY (${cs.primaryKey.to.map(q).join(', ')})`);
    }
    if (parts.length > 0) out.push(`ALTER TABLE ${q(table)} ${parts.join(', ')}`);
  }

  // ---- 4) 加自增：主键就位之后才能声明 AUTO_INCREMENT
  const upgraded = new Set<string>();
  const upgrade = (col: CanonicalColumn) => {
    if (upgraded.has(col.name)) return;
    upgraded.add(col.name);
    out.push(`ALTER TABLE ${q(table)} MODIFY COLUMN ${mysqlColumnDef('mysql', col)}`);
  };
  for (const name of addedNeedAi) {
    const col = byName.get(name);
    if (col?.effectiveAutoIncrement) upgrade(col);
  }
  for (const m of cs.modified) {
    if (!m.before.effectiveAutoIncrement && m.after.effectiveAutoIncrement) upgrade(m.after);
  }

  // ---- 5) 改名（含定义变化时合并为一条 CHANGE COLUMN——保留列位置与数据）
  for (const r of cs.renamed) {
    const after = byName.get(r.to);
    if (!after) continue;
    if (r.definitionChanged) {
      out.push(`ALTER TABLE ${q(table)} CHANGE COLUMN ${q(r.from)} ${mysqlColumnDef('mysql', after)}`);
    } else {
      out.push(`ALTER TABLE ${q(table)} RENAME COLUMN ${q(r.from)} TO ${q(r.to)}`);
    }
  }

  // ---- 6) 其余列定义修改（自增的升/降级已在 1)/4) 处理）
  for (const m of cs.modified) {
    if (downgraded.has(m.name) || upgraded.has(m.name)) continue;
    out.push(`ALTER TABLE ${q(table)} MODIFY COLUMN ${mysqlColumnDef('mysql', m.after)}`);
  }

  // ---- 7) 删除列（先于表重命名，使用旧表名）
  for (const name of cs.dropped) {
    out.push(`ALTER TABLE ${q(table)} DROP COLUMN ${q(name)}`);
  }

  // 7) 表注释（新表名语义，但 MySQL 表未改名时无歧义；改名场景随 8) 生效）
  if (cs.comment) {
    out.push(`ALTER TABLE ${q(cs.rename ? cs.rename.to : table)} COMMENT='${esc(cs.comment.to)}'`);
  }

  // 8) 表重命名最后执行（避免前述语句引用失效）
  if (cs.rename) {
    out.push(`RENAME TABLE ${q(cs.rename.from)} TO ${q(cs.rename.to)}`);
  }
  return out;
}

// ---------------------------------------------------------------- PostgreSQL / CockroachDB

function emitPgAlter(kind: DialectKind, cs: TableChangeSet, desired: CanonicalTable): string[] {
  const q = (n: string) => quote(kind, n);
  const out: string[] = [];
  const byName = new Map(desired.columns.map((c) => [c.name, c]));
  const table = cs.rename ? cs.rename.from : desired.name;

  // 表注释
  if (cs.comment) {
    out.push(`COMMENT ON TABLE ${q(table)} IS '${esc(cs.comment.to)}'`);
  }

  // 改名（改名后定义变化用新名继续 ALTER；RENAME 必须先于其它 ALTER 执行）
  for (const r of cs.renamed) {
    out.push(`ALTER TABLE ${q(table)} RENAME COLUMN ${q(r.from)} TO ${q(r.to)}`);
    const after = byName.get(r.to);
    if (after && r.definitionChanged) {
      pushPgColumnAlters(out, kind, table, after, r.modifiedFields);
      if (r.modifiedFields.includes('comment')) {
        pushPgColumnComment(out, kind, table, after);
      }
    }
  }

  // 新增列
  for (const col of cs.added) {
    out.push(`ALTER TABLE ${q(table)} ADD COLUMN ${pgColumnDef(kind, col)}`);
    if (col.comment) pushPgColumnComment(out, kind, table, col);
  }

  // 修改列：按 fields 精确输出（单归属——不再无条件输出三条冗余语句）
  for (const m of cs.modified) {
    pushPgColumnAlters(out, kind, table, m.after, m.fields);
    if (m.fields.includes('comment')) {
      pushPgColumnComment(out, kind, table, m.after);
    }
  }

  // 删除列
  for (const name of cs.dropped) {
    out.push(`ALTER TABLE ${q(table)} DROP COLUMN ${q(name)}`);
  }

  // 主键
  if (cs.primaryKey) {
    if (cs.primaryKey.from.length > 0) {
      out.push(`ALTER TABLE ${q(table)} DROP CONSTRAINT ${q(`${table}_pkey`)}`);
    }
    if (cs.primaryKey.to.length > 0) {
      out.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(`${table}_pkey`)} PRIMARY KEY (${cs.primaryKey.to.map(q).join(', ')})`);
    }
  }

  // 表重命名最后执行
  if (cs.rename) {
    out.push(`ALTER TABLE ${q(cs.rename.from)} RENAME TO ${q(cs.rename.to)}`);
  }
  return out;
}

function pushPgColumnAlters(
  out: string[],
  kind: DialectKind,
  table: string,
  col: CanonicalColumn,
  fields: TableChangeSet['modified'][number]['fields']
): void {
  const q = (n: string) => quote(kind, n);
  if (fields.includes('type')) {
    out.push(`ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} SET DATA TYPE ${renderType(col, kind)}`);
  }
  if (fields.includes('nullable')) {
    out.push(
      col.nullable
        ? `ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} DROP NOT NULL`
        : `ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} SET NOT NULL`
    );
  }
  if (fields.includes('default')) {
    const dv = renderDefault(col, kind);
    out.push(
      dv === null
        ? `ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} DROP DEFAULT`
        : `ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} SET DEFAULT ${dv}`
    );
  }
  // autoIncrement 字段变化（PG 需要序列迁移，渲染层按 IDENTITY 表达）
  if (fields.includes('autoIncrement')) {
    if (col.effectiveAutoIncrement && !/SERIAL/i.test(renderType(col, kind))) {
      out.push(`ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} ADD GENERATED ALWAYS AS IDENTITY`);
    } else {
      out.push(`ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} DROP IDENTITY IF EXISTS`);
    }
  }
}

function pushPgColumnComment(
  out: string[],
  kind: DialectKind,
  table: string,
  col: CanonicalColumn
): void {
  const q = (n: string) => quote(kind, n);
  out.push(`COMMENT ON COLUMN ${q(table)}.${q(col.name)} IS '${esc(col.comment)}'`);
}

// ---------------------------------------------------------------- SQLite（重建表）

function emitSqliteRebuild(
  original: CanonicalTable,
  desired: CanonicalTable,
  cs: TableChangeSet
): string[] {
  const q = (n: string) => quote('sqlite', n);
  const table = cs.rename ? cs.rename.from : desired.name;
  const temp = `_rebuild_${table}`;
  const renameToOld = new Map(cs.renamed.map((r) => [r.to, r.from]));

  // CREATE：按 desired 全量列建临时表——与前端建表共用 emitCreateDdl（单一出口）
  const createSql = emitCreateDdl('sqlite', desired, { tableNameOverride: temp })[0] ?? '';

  // INSERT ... SELECT：改名列从旧名取值；新列用默认值/NULL 占位；删除列不迁移
  const pairs = desired.columns.map((col) => {
    const oldName = renameToOld.get(col.name);
    if (oldName) return { target: col.name, expr: q(oldName) };
    const originalCol = original.columns.find((c) => c.name === col.name);
    if (originalCol) return { target: col.name, expr: q(col.name) };
    const dv = renderDefault(col, 'sqlite');
    return { target: col.name, expr: dv ?? 'NULL' };
  });

  const out: string[] = [];
  out.push('-- SQLite 不支持直接 ALTER 列/主键，以下为重建表序列（请置于事务中执行）');
  out.push('PRAGMA foreign_keys = OFF');
  out.push(`DROP TABLE IF EXISTS ${q(temp)}`);
  out.push(createSql);
  out.push(`INSERT INTO ${q(temp)} (${pairs.map((p) => q(p.target)).join(', ')}) SELECT ${pairs.map((p) => p.expr).join(', ')} FROM ${q(table)}`);
  out.push(`DROP TABLE ${q(table)}`);
  out.push(`ALTER TABLE ${q(temp)} RENAME TO ${q(desired.name)}`);
  out.push('PRAGMA foreign_keys = ON');
  return out;
}

// ---------------------------------------------------------------- Oracle

function emitOracleAlter(cs: TableChangeSet, desired: CanonicalTable, schema?: string): string[] {
  const q = (n: string) => quote('oracle', n);
  const tq = (n: string) => oracleTableRef(n, schema);
  const out: string[] = [];
  const byName = new Map(desired.columns.map((c) => [c.name, c]));
  const table = cs.rename ? cs.rename.from : desired.name;

  if (cs.comment) {
    out.push(`COMMENT ON TABLE ${tq(table)} IS '${esc(cs.comment.to)}'`);
  }

  for (const r of cs.renamed) {
    out.push(`ALTER TABLE ${tq(table)} RENAME COLUMN ${q(r.from)} TO ${q(r.to)}`);
    const after = byName.get(r.to);
    if (after && r.definitionChanged) {
      out.push(`ALTER TABLE ${tq(table)} MODIFY (${oracleColumnDef(after)})`);
      if (r.modifiedFields.includes('comment')) {
        out.push(`COMMENT ON COLUMN ${tq(table)}.${q(after.name)} IS '${esc(after.comment)}'`);
      }
    }
  }

  for (const col of cs.added) {
    out.push(`ALTER TABLE ${tq(table)} ADD (${oracleColumnDef(col)})`);
    if (col.comment) {
      out.push(`COMMENT ON COLUMN ${tq(table)}.${q(col.name)} IS '${esc(col.comment)}'`);
    }
  }

  for (const m of cs.modified) {
    out.push(`ALTER TABLE ${tq(table)} MODIFY (${oracleColumnDef(m.after)})`);
    if (m.fields.includes('comment')) {
      out.push(`COMMENT ON COLUMN ${tq(table)}.${q(m.after.name)} IS '${esc(m.after.comment)}'`);
    }
  }

  for (const name of cs.dropped) {
    out.push(`ALTER TABLE ${tq(table)} DROP COLUMN ${q(name)}`);
  }

  if (cs.primaryKey) {
    if (cs.primaryKey.from.length > 0) {
      out.push(`ALTER TABLE ${tq(table)} DROP CONSTRAINT ${q(`${table}_pkey`)}`);
    }
    if (cs.primaryKey.to.length > 0) {
      out.push(`ALTER TABLE ${tq(table)} ADD CONSTRAINT ${q(`${table}_pkey`)} PRIMARY KEY (${cs.primaryKey.to.map(q).join(', ')})`);
    }
  }

  if (cs.rename) {
    out.push(`ALTER TABLE ${tq(cs.rename.from)} RENAME TO ${q(cs.rename.to)}`);
  }
  return out;
}

function oracleColumnDef(col: CanonicalColumn): string {
  const type = renderType(col, 'oracle');
  let def = `${quote('oracle', col.name)} ${type}`;
  const dv = renderDefault(col, 'oracle');
  // Oracle 列定义顺序：DEFAULT → GENERATED ... AS IDENTITY → NOT NULL。
  // 旧实现把 DEFAULT 放在 NOT NULL 后，直接报 ORA-03076。
  if (dv !== null) def += ` DEFAULT ${dv}`;
  const isNumeric =
    /^(?:NUMBER|NUMERIC|DECIMAL|DEC|FLOAT|DOUBLE PRECISION|DOUBLE|REAL|INTEGER|INT|SMALLINT|BIGINT|BINARY_FLOAT|BINARY_DOUBLE)\b/i.test(type);
  if (col.effectiveAutoIncrement && isNumeric) {
    def += ' GENERATED BY DEFAULT AS IDENTITY';
  }
  if (!col.nullable) def += ' NOT NULL';
  return def;
}

// ---------------------------------------------------------------- ClickHouse

/**
 * ClickHouse：ADD / DROP / MODIFY / RENAME COLUMN。
 *
 * 注意两点与通用方言的差异：
 *   - 可空性由 Nullable(...) 表达，裸类型即不可空，不能写 NOT NULL（与 emitClickhouseCreate 一致）；
 *   - 主键=排序键（ORDER BY），不是普通约束，变更需 MODIFY ORDER BY 且限制很多，
 *     能力表已声明 alterPrimaryKey=false，调用方会先报明确错误，故这里不臆造主键语句。
 */
function emitClickHouseAlter(cs: TableChangeSet, desired: CanonicalTable): string[] {
  const q = (n: string) => quote('clickhouse', n);
  const out: string[] = [];
  const byName = new Map(desired.columns.map((c) => [c.name, c]));
  const table = cs.rename ? cs.rename.from : desired.name;

  const defOf = (col: CanonicalColumn): string => {
    const base = renderType(col, 'clickhouse');
    const type = col.nullable && !/^Nullable\(/i.test(base) ? `Nullable(${base})` : base;
    let def = `${q(col.name)} ${type}`;
    const dv = renderDefault(col, 'clickhouse');
    if (dv !== null) def += ` DEFAULT ${dv}`;
    if (col.comment) def += ` COMMENT '${esc(col.comment)}'`;
    return def;
  };

  for (const col of cs.added) {
    out.push(`ALTER TABLE ${q(table)} ADD COLUMN ${defOf(col)}`);
  }

  // 重命名：先改名，再补一条 MODIFY COLUMN 应用同时发生的定义变化
  for (const r of cs.renamed) {
    out.push(`ALTER TABLE ${q(table)} RENAME COLUMN ${q(r.from)} TO ${q(r.to)}`);
    const after = byName.get(r.to);
    if (after && r.definitionChanged) {
      out.push(`ALTER TABLE ${q(table)} MODIFY COLUMN ${defOf(after)}`);
    }
  }

  for (const m of cs.modified) {
    out.push(`ALTER TABLE ${q(table)} MODIFY COLUMN ${defOf(m.after)}`);
  }

  for (const name of cs.dropped) {
    out.push(`ALTER TABLE ${q(table)} DROP COLUMN ${q(name)}`);
  }

  if (cs.comment) {
    out.push(`ALTER TABLE ${q(table)} MODIFY COMMENT '${esc(cs.comment.to)}'`);
  }

  if (cs.rename) {
    out.push(`RENAME TABLE ${q(cs.rename.from)} TO ${q(cs.rename.to)}`);
  }

  return out;
}

// ---------------------------------------------------------------- SQL Server

function emitMssqlAlter(
  cs: TableChangeSet,
  desired: CanonicalTable,
  pkConstraintName?: string,
  defaultConstraintNames?: Record<string, string>
): string[] {
  const q = (n: string) => quote('mssql', n);
  const out: string[] = [];
  const byName = new Map(desired.columns.map((c) => [c.name, c]));
  const table = cs.rename ? cs.rename.from : desired.name;
  const newPkSet = new Set(desired.primaryKey);

  if (cs.comment) {
    out.push(mssqlTableComment(table, cs.comment.to));
  }

  for (const r of cs.renamed) {
    out.push(`EXEC sp_rename N'dbo.${esc(table)}.${esc(r.from)}', N'${esc(r.to)}', N'COLUMN'`);
    const after = byName.get(r.to);
    if (after && r.definitionChanged) {
      pushMssqlColumnAlter(out, table, after);
    }
  }

  for (const col of cs.added) {
    let def = `ALTER TABLE ${q(table)} ADD ${q(col.name)} ${renderType(col, 'mssql')}`;
    if (!col.nullable) def += ' NOT NULL';
    const dv = renderDefault(col, 'mssql');
    if (dv !== null) def += ` DEFAULT ${dv}`;
    out.push(def);
    if (col.effectiveAutoIncrement) {
      // IDENTITY 不能 ALTER 添加，仅提示
      out.push(`-- 列 ${col.name} 需要自增：SQL Server 不支持对已有列追加 IDENTITY`);
    }
    if (col.comment) {
      out.push(mssqlColumnComment(table, col.name, col.comment));
    }
  }

  for (const m of cs.modified) {
    if (m.fields.includes('type') || m.fields.includes('nullable')) {
      pushMssqlColumnAlter(out, table, m.after);
    }
    if (m.fields.includes('default')) {
      const dv = renderDefault(m.after, 'mssql');
      // SQL Server 的默认约束名是自动生成的（DF__<table>__<col>__<hash>），无法推断；
      // 优先用回查到的真实名，拿不到时退回约定名（我们自己建的约束才用此名）。
      // 有默认值要改/删但原始态无默认 → 不存在可删的约束，直接 ADD 即可。
      const realName = defaultConstraintNames?.[m.name];
      const cname = realName ?? `DF_${table}_${m.name}`;
      const hasOld = m.before.defaultKind !== 'none' || !!realName;
      if (dv !== null && !hasOld) {
        out.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(cname)} DEFAULT ${dv} FOR ${q(m.after.name)}`);
      } else if (realName) {
        out.push(`ALTER TABLE ${q(table)} DROP CONSTRAINT ${q(realName)}`);
        if (dv !== null) out.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(cname)} DEFAULT ${dv} FOR ${q(m.after.name)}`);
      } else if (hasOld) {
        out.push(`ALTER TABLE ${q(table)} DROP CONSTRAINT ${q(cname)}`);
        if (dv !== null) out.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(cname)} DEFAULT ${dv} FOR ${q(m.after.name)}`);
      }
    }
    if (m.fields.includes('autoIncrement')) {
      out.push(`-- 列 ${m.after.name} 自增变更：SQL Server 不支持对已有列追加/移除 IDENTITY`);
    }
    if (m.fields.includes('comment')) {
      out.push(mssqlColumnComment(table, m.after.name, m.after.comment));
    }
  }

  for (const name of cs.dropped) {
    out.push(`ALTER TABLE ${q(table)} DROP COLUMN ${q(name)}`);
  }

  if (cs.primaryKey) {
    if (cs.primaryKey.from.length > 0) {
      // 删除旧主键必须用系统表查到的真实约束名；拿不到时调用方已判为错误，不会走到这里
      out.push(`ALTER TABLE ${q(table)} DROP CONSTRAINT ${q(pkConstraintName || `${table}_pkey`)}`);
    }
    if (cs.primaryKey.to.length > 0) {
      // 新建主键的约束名由我们指定，后续变更即可按同名回查到
      out.push(`ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(`${table}_pkey`)} PRIMARY KEY (${cs.primaryKey.to.map(q).join(', ')})`);
    }
  }

  if (cs.rename) {
    out.push(`EXEC sp_rename N'dbo.${esc(cs.rename.from)}', N'${esc(cs.rename.to)}'`);
  }
  void newPkSet;
  return out;
}

function pushMssqlColumnAlter(out: string[], table: string, col: CanonicalColumn): void {
  const q = (n: string) => quote('mssql', n);
  out.push(
    `ALTER TABLE ${q(table)} ALTER COLUMN ${q(col.name)} ${renderType(col, 'mssql')} ${col.nullable ? 'NULL' : 'NOT NULL'}`
  );
}

function mssqlColumnComment(table: string, column: string, comment: string): string {
  // 幂等：同 mssqlTableComment，先条件删除再添加，避免 "Property already exists"
  return (
    `IF EXISTS (SELECT 1 FROM sys.extended_properties ep JOIN sys.objects o ON o.object_id = ep.major_id ` +
    `JOIN sys.columns c ON c.object_id = ep.major_id AND c.column_id = ep.minor_id ` +
    `WHERE ep.name = N'MS_Description' AND o.name = N'${esc(table)}' AND c.name = N'${esc(column)}') ` +
    `EXEC sp_dropextendedproperty @name = N'MS_Description', @level0type = N'SCHEMA', @level0name = N'dbo', ` +
    `@level1type = N'TABLE', @level1name = N'${esc(table)}', @level2type = N'COLUMN', @level2name = N'${esc(column)}';\n` +
    `EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'${esc(comment)}', @level0type = N'SCHEMA', @level0name = N'dbo', ` +
    `@level1type = N'TABLE', @level1name = N'${esc(table)}', @level2type = N'COLUMN', @level2name = N'${esc(column)}'`
  );
}
