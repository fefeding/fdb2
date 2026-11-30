/**
 * 跨库同步的数据阶段：按「目标列类型」把源值转换成驱动可绑定、目标库可接受的值。
 *
 * 与 ddl-emitter 的 renderType/renderDefault 对称——DDL 阶段翻译类型名，
 * 数据阶段翻译值。没有这一层时：
 *   - PG boolean true/false 绑定到 SQLite 直接抛 "can only bind numbers, strings..."；
 *   - MySQL BIT 列的 Buffer 绑定到 Oracle NUMBER / MSSQL BIT 报错；
 *   - MySQL 零日期 '0000-00-00 00:00:00' 让 Oracle/PG/MSSQL 报日期非法；
 *   - 空串 '' 写入 Oracle NOT NULL 列触发 ORA-01400（Oracle 把 '' 视为 NULL）；
 *   - 显式写入自增列让 PG GENERATED ALWAYS / MSSQL IDENTITY 拒绝整批。
 *
 * 纯函数，不做 IO；目标列类型来自 canonicalizeTableEntity（与 DDL 共用同一套 baseType 词汇）。
 */
import type { CanonicalColumn } from '../../model/ddl-spec';
import type { DialectKind } from '../dialect';

export interface SyncValueContext {
  targetKind: DialectKind;
  /** 目标列（大小写不敏感匹配源行 key） */
  targetColumns: CanonicalColumn[];
  /** 源库方言，用于解释源值的形态（如 MySQL 零日期） */
  sourceKind?: DialectKind;
}

export interface ConvertedRows {
  rows: Record<string, any>[];
  /** 被跳过的自增列（PG GENERATED ALWAYS / MSSQL IDENTITY 不允许显式写值） */
  skippedAutoIncrementColumns: string[];
  /** 源行 key 无法匹配到目标列的键（不会写入） */
  unmatchedKeys: string[];
}

const ZERO_DATE = /^['"]?(?:0000-00-00(?:[ T]00:00:00(?:\.0+)?)?)['"]?$/i;

function normalizeKey(name: string): string {
  return String(name ?? '').trim().toLowerCase();
}

/** 时间类型多词写法 → 词干（PG 的 `timestamp without time zone` 必须归一，否则零日期检测被绕过） */
function normalizeTemporalType(s: string): string {
  const m = /^(TIMESTAMP|TIME)\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE$/i.exec(s);
  return m ? (m[1] ?? s) : s;
}

/** 目标列的基础类型（大写首 token），用于分类 */
function baseTypeOf(col: CanonicalColumn): string {
  const token = /^([A-Za-z0-9_ ]+?)(?:\(|$)/.exec(col.baseType.trim());
  return normalizeTemporalType((token?.[1] ?? col.baseType).trim().toUpperCase());
}

const BOOL_TYPES = new Set(['BOOL', 'BOOLEAN', 'BIT', 'TINYINT']);
const INT_TYPES = new Set([
  'INT', 'INTEGER', 'SMALLINT', 'BIGINT', 'TINYINT', 'MEDIUMINT', 'NUMBER', 'NUMERIC', 'DECIMAL', 'DEC',
  'INT8', 'INT16', 'INT32', 'INT64', 'UINT8', 'UINT16', 'UINT32', 'UINT64', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL'
]);
// DATETIME64(ClickHouse)、DATETIMEOFFSET/SMALLDATETIME(MSSQL)、TIMETZ(CRDB) 都按时间处理，
// 确保零日期 → NULL、Date 原样透传的语义跨库一致。
const DATE_TYPES = new Set([
  'DATE', 'DATETIME', 'DATETIME2', 'DATETIME64', 'DATETIMEOFFSET', 'SMALLDATETIME',
  'TIMESTAMP', 'TIMESTAMPTZ', 'TIME', 'TIMETZ'
]);
const BINARY_TYPES = new Set(['BINARY', 'VARBINARY', 'BLOB', 'TINYBLOB', 'MEDIUMBLOB', 'LONGBLOB', 'BYTEA', 'RAW', 'IMAGE']);
const STRING_TYPES = new Set([
  'CHAR', 'VARCHAR', 'VARCHAR2', 'NVARCHAR', 'NVARCHAR2', 'NCHAR', 'TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT',
  'CLOB', 'NCLOB', 'LONG', 'STRING', 'FIXEDSTRING'
]);

function isBoolType(base: string): boolean {
  return base === 'BOOL' || base === 'BOOLEAN';
}

function isBitStorage(base: string, kind: DialectKind): boolean {
  // MySQL TINYINT(1) 习惯当布尔；ClickHouse Bool；其余方言的 BIT
  return base === 'BIT' || (kind === 'mysql' && base === 'TINYINT');
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  if (Buffer.isBuffer(value)) {
    // BIT(n) 的 Buffer 低位在前；取无符号整数
    return value.length === 0 ? 0 : value.readUIntLE(0, Math.min(value.length, 6));
  }
  return null;
}

/** 各方言绑定变量前的最后一跳：驱动不接受的 JS 类型在这里降级 */
function coerceForDriver(kind: DialectKind, value: unknown): unknown {
  if (typeof value === 'bigint') {
    // tedious / 旧版 node-oracledb 不接受 bigint
    return kind === 'mssql' || kind === 'oracle' ? Number(value) : value;
  }
  return value;
}

/**
 * 把一批源行按目标列定义转换。
 * - 列匹配大小写不敏感（Oracle 列名大写加引号、MySQL/PG 小写）；
 * - 自增列：PG GENERATED ALWAYS / MSSQL IDENTITY 不允许显式写值 → 跳过并记录；
 * - 值转换按目标列类型，而非源 JS 类型。
 */
export function convertRowsForTarget(rows: Record<string, any>[], ctx: SyncValueContext): ConvertedRows {
  const targetByName = new Map<string, CanonicalColumn>();
  for (const col of ctx.targetColumns) targetByName.set(normalizeKey(col.name), col);
  // 目标列信息为空（权限不足/读结构失败/尚未回读）时不能按列过滤——否则会把整行清空后静默写入空记录，
  // 此时退化为「按源值原样透传 + 仅做与列类型无关的通用转换」。
  const filterByTargetColumns = ctx.targetColumns.length > 0;

  const skipAutoInc = ctx.targetKind === 'postgres' || ctx.targetKind === 'cockroachdb' || ctx.targetKind === 'mssql';
  const skippedAutoIncrementColumns = new Set<string>();
  const unmatchedKeys = new Set<string>();

  const out = rows.map((row) => {
    const result: Record<string, any> = {};
    if (!row || typeof row !== 'object') return result;
    for (const [key, raw] of Object.entries(row)) {
      const col = targetByName.get(normalizeKey(key));
      if (!col) {
        if (filterByTargetColumns) {
          unmatchedKeys.add(key);
          continue;
        }
        result[key] = coerceForDriver(ctx.targetKind, convertValue(raw, null, ctx.targetKind, ctx.sourceKind));
        continue;
      }
      if (skipAutoInc && col.effectiveAutoIncrement) {
        skippedAutoIncrementColumns.add(col.name);
        continue;
      }
      result[col.name] = coerceForDriver(ctx.targetKind, convertValue(raw, col, ctx.targetKind, ctx.sourceKind));
    }
    return result;
  });

  return {
    rows: out,
    skippedAutoIncrementColumns: [...skippedAutoIncrementColumns],
    unmatchedKeys: [...unmatchedKeys]
  };
}

function convertValue(
  raw: unknown,
  col: CanonicalColumn | null,
  targetKind: DialectKind,
  sourceKind?: DialectKind
): unknown {
  if (raw === undefined || raw === null) return null;
  // 无目标列信息：只做不依赖类型的通用转换（对象/数组 → JSON，Buffer → 十六进制交给驱动）
  if (!col) {
    if (raw instanceof Date || Buffer.isBuffer(raw)) return raw;
    if (typeof raw === 'object') return JSON.stringify(raw);
    return raw;
  }
  const base = baseTypeOf(col);

  // 1) 时间：零日期 → NULL；其余 Date/字符串交给驱动
  if (DATE_TYPES.has(base)) {
    if (typeof raw === 'string') {
      if (ZERO_DATE.test(raw)) return null;
      return raw;
    }
    if (raw instanceof Date) return raw;
    if (typeof raw === 'number' || typeof raw === 'bigint') return raw;
    return null;
  }

  // 2) 布尔/位：true/false、0/1、Buffer(BIT) 统一转成目标存储形态
  if (isBoolType(base)) {
    const n = toNumber(raw);
    if (n === null) return null;
    if (targetKind === 'postgres' || targetKind === 'cockroachdb') return n !== 0;
    if (targetKind === 'clickhouse') return n !== 0;
    return n !== 0 ? 1 : 0;
  }
  if (isBitStorage(base, targetKind)) {
    const n = toNumber(raw);
    return n === null ? null : (n !== 0 ? 1 : 0);
  }

  // 3) 整数：布尔/Buffer(BIT)/数字字符串 → number
  if (INT_TYPES.has(base)) {
    const n = toNumber(raw);
    return n;
  }

  // 4) 二进制：Buffer 原样；十六进制字符串 → Buffer
  if (BINARY_TYPES.has(base)) {
    if (Buffer.isBuffer(raw)) return raw;
    if (typeof raw === 'string' && /^(?:[0-9a-f]{2})+$/i.test(raw)) return Buffer.from(raw, 'hex');
    return raw;
  }

  // 5) 字符串：Oracle 把空串当 NULL，NOT NULL 列上写入 '' 会 ORA-01400，转成单个空格保住数据
  if (STRING_TYPES.has(base)) {
    if (raw instanceof Date) return raw.toISOString();
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      // MySQL/PG 的 JSON 列驱动已解析为对象；数组列（PG）同样序列化
      return JSON.stringify(raw);
    }
    if (Array.isArray(raw)) return JSON.stringify(raw);
    if (Buffer.isBuffer(raw)) return raw.toString('utf8');
    if (targetKind === 'oracle' && raw === '' && !col.nullable) return ' ';
    return raw;
  }

  // 6) 浮点：数字字符串 → number
  if (/^(?:FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC|NUMBER)\b/i.test(base)) {
    const n = toNumber(raw);
    return n === null ? raw : n;
  }

  return raw;
}

/** 各方言单条 INSERT 允许的绑定变量上限，用于计算分批大小 */
export const BIND_PARAM_LIMITS: Partial<Record<DialectKind, number>> = {
  mssql: 2100,
  postgres: 65535,
  cockroachdb: 65535,
  sqlite: 999,
  mysql: 65535,
  oracle: 1000
};

/**
 * 按列数与目标方言的绑定变量上限计算安全批大小。
 * Oracle 走逐行插入，不受变量总数限制，但仍按保守值分批以便失败重试。
 */
export function safeBatchSize(targetKind: DialectKind, columnCount: number, desired = 1000): number {
  const cols = Math.max(1, columnCount);
  const limit = BIND_PARAM_LIMITS[targetKind];
  if (!limit) return desired;
  return Math.max(1, Math.min(desired, Math.floor(limit / cols)));
}
