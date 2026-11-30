/**
 * 网格批量编辑：剪贴板解析、单元格类型转换、定位条件构造。
 * 纯函数，不依赖组件实例，便于单测与 VSCode webview 静态打包。
 */
import type { ColumnEntity } from '@/typings/database';
import { isNumericType, isBooleanType, isJsonType, isArrayType } from '@/utils/database-types';

export interface CoercedCell {
  value: any;
  error?: string;
}

/** 解析 Excel / 文本表格粘贴内容。含 Tab 视为 TSV，否则按 CSV 解析。 */
export function parsePastedTable(text: string): string[][] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) return [];

  const delimiter = lines.some(line => line.includes('\t')) ? '\t' : ',';
  if (delimiter === '\t') {
    return lines.map(line => line.split('\t'));
  }

  // 轻量 CSV 解析：支持双引号包裹、"" 转义，不支持跨行引号字段。
  const rows: string[][] = [];
  let current: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      current.push(field);
      field = '';
    } else if (ch === '\n') {
      current.push(field);
      rows.push(current);
      current = [];
      field = '';
    } else {
      field += ch;
    }
  }
  current.push(field);
  rows.push(current);
  return rows.filter(row => row.some(cell => cell.trim() !== ''));
}

/** 主键/自增列作为写入目标没有意义：主键用于定位，自增由数据库生成。 */
export function isReadOnlyColumn(column: ColumnEntity): boolean {
  return Boolean(column.isAutoIncrement || column.isPrimary);
}

/** 把剪贴板字符串转换为列对应的数据库值。 */
export function coerceCellValue(raw: string, column: ColumnEntity): CoercedCell {
  const text = raw.trim();
  if (text === '' || /^null$/i.test(text)) {
    if (!column.nullable) {
      return { value: null, error: 'NOT_NULL' };
    }
    return { value: null };
  }

  const type = (column.type || '').toLowerCase();
  if (isNumericType(type)) {
    const value = Number(text);
    if (!Number.isFinite(value)) return { value: text, error: 'INVALID_NUMBER' };
    return { value };
  }
  if (isBooleanType(type)) {
    if (/^(1|true|yes|y|t)$/i.test(text)) return { value: true };
    if (/^(0|false|no|n|f)$/i.test(text)) return { value: false };
    return { value: text, error: 'INVALID_BOOLEAN' };
  }
  if (isJsonType(type) || isArrayType(type)) {
    try {
      return { value: JSON.parse(text) };
    } catch {
      return { value: text, error: 'INVALID_JSON' };
    }
  }
  const enumMatch = type.match(/enum\s*\((.*)\)/i);
  if (enumMatch) {
    const values = (enumMatch[1] || '').split(',').map(item => item.trim().replace(/^['"]|['"]$/g, ''));
    if (!values.includes(text)) return { value: text, error: 'INVALID_ENUM' };
  }
  return { value: raw };
}

/**
 * 用主键构造 where；无主键时退化为整行等值条件（与 data-editor 的行为一致）。
 * NULL 列必须显式带上（后端渲染为 IS NULL）：否则无主键表中若有其他列值相同的行，一次 UPDATE 会命中多行。
 */
export function buildRowWhere(row: any, columns: ColumnEntity[]): Record<string, any> | null {
  const primaryKeys = columns.filter(col => col.isPrimary);
  const keys = primaryKeys.length ? primaryKeys : columns;
  const where: Record<string, any> = {};
  for (const col of keys) {
    const value = row?.[col.name];
    if (value === undefined) continue;
    where[col.name] = value;
  }
  return Object.keys(where).length ? where : null;
}

/** 比较单元格值：DB 可能把数字返回成字符串，对象则是新引用，直接 === 会误判为脏。 */
export function cellValuesEqual(a: any, b: any, column: ColumnEntity): boolean {
  if (a === b) return true;
  // null 与 undefined 都表示"无值"（行数据缺字段 vs 显式 NULL），不能算作修改
  if (a == null && b == null) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  if (isNumericType(column.type)) return Number(a) === Number(b);
  return String(a) === String(b);
}

/** 单元格显示值；保留 NULL 的可视化，与表格原有格式保持一致。 */
export function toDisplayValue(value: any, column: ColumnEntity | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
