import { describe, expect, it } from 'vitest';
import { normalizeImportRows } from '../service/database/database.service';

const columns = [
  { name: 'id', type: 'bigint' },
  { name: 'amount', type: 'decimal(30,10)' },
  { name: 'name', type: 'varchar(50)' },
  { name: 'created_at', type: 'datetime' },
  { name: 'active', type: 'boolean' }
];

describe('normalizeImportRows', () => {
  it('大整数与高精度 decimal 字符串保留原值，避免静默丢精度', () => {
    const [row] = normalizeImportRows([{
      id: '9007199254740993',
      amount: '12345678901234567890.1234567890',
      name: 'order-1'
    }], columns);

    expect(row.id).toBe('9007199254740993');
    expect(row.amount).toBe('12345678901234567890.1234567890');
  });

  it('安全范围内的数值仍转成 number', () => {
    const [row] = normalizeImportRows([{ id: '42', amount: '12.34' }], columns);
    expect(row.id).toBe(42);
    expect(row.amount).toBe(12.34);
  });

  it('空串只对非文本列转 null，文本列保留空串', () => {
    const [row] = normalizeImportRows([{
      name: '',
      created_at: '',
      active: '',
      amount: ''
    }], columns);

    expect(row.name).toBe('');
    expect(row.created_at).toBeNull();
    expect(row.active).toBeNull();
    expect(row.amount).toBeNull();
  });

  it('所有行按 getColumns 的列全集对齐，缺失列补 null', () => {
    const rows = normalizeImportRows([
      {},
      { name: 'first' },
      { id: '7', amount: '1.5' }
    ], columns);
    const expectedKeys = columns.map((column) => column.name);

    expect(rows).toHaveLength(3);
    expect(rows.every((row) => Object.keys(row).join(',') === expectedKeys.join(','))).toBe(true);
    expect(rows[0]).toEqual(Object.fromEntries(expectedKeys.map((key) => [key, null])));
    expect(rows[1]).toEqual({
      id: null,
      amount: null,
      name: 'first',
      created_at: null,
      active: null
    });
    expect(rows[2]).toEqual({
      id: 7,
      amount: 1.5,
      name: null,
      created_at: null,
      active: null
    });
  });

  it('跳过自增/identity 列，避免显式写值导致整批导入失败', () => {
    const columnsWithIdentity = [...columns, { name: 'auto_id', type: 'bigint', isAutoIncrement: true }];
    const [row] = normalizeImportRows([{ auto_id: '99', name: 'order-2' }], columnsWithIdentity);

    expect(row).not.toHaveProperty('auto_id');
    expect(row.id).toBeNull();
    expect(row.name).toBe('order-2');
  });
});
