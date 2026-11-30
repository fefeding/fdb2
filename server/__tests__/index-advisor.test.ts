import { describe, expect, it } from 'vitest';
import { extractReferencedColumns, suggestIndexes } from '../core/index-advisor';
import { normalizePlan } from '../core/query-plan';

describe('extractReferencedColumns', () => {
  it('解析别名并区分过滤列与排序列', () => {
    const result = extractReferencedColumns(
      'SELECT o.id FROM orders o JOIN users u ON u.id = o.user_id WHERE o.status = ? ORDER BY o.created_at'
    );
    expect(result.filterColumns).toEqual(expect.arrayContaining([
      { table: 'orders', column: 'status' },
      { table: 'users', column: 'id' },
      { table: 'orders', column: 'user_id' }
    ]));
    expect(result.sortColumns).toEqual([{ table: 'orders', column: 'created_at' }]);
  });

  it('ORDER BY 的 ASC/DESC 不被误当成列', () => {
    const result = extractReferencedColumns('SELECT * FROM orders ORDER BY created_at DESC, status ASC');
    expect(result.sortColumns).toEqual([
      { table: 'orders', column: 'created_at' },
      { table: 'orders', column: 'status' }
    ]);
  });
});

describe('suggestIndexes', () => {
  const plan = normalizePlan('mysql', [
    { id: 1, select_type: 'SIMPLE', table: 'orders', type: 'ALL', key: null, rows: 90000, Extra: 'Using where; Using filesort' }
  ]);

  it('全表扫描 + 长耗时给出高优先级候选 DDL', () => {
    const result = suggestIndexes({
      dialect: 'mysql',
      sql: 'SELECT * FROM orders WHERE status = ? ORDER BY created_at',
      plan,
      indexesByTable: {},
      durationMs: 5000,
      sampleCount: 7
    });
    expect(result[0]?.kind).toBe('missing_index');
    expect(result[0]?.severity).toBe('high');
    expect(result[0]?.createSql).toMatch(/^CREATE INDEX .* ON `orders` \(`status`, `created_at`\)$/);
  });

  it('已有索引覆盖过滤列时不再重复建议建索引', () => {
    const result = suggestIndexes({
      dialect: 'mysql',
      sql: 'SELECT * FROM orders WHERE status = ?',
      plan,
      indexesByTable: { orders: [{ name: 'idx_status', columns: ['status'] }] },
      durationMs: 10
    });
    expect(result.some((item) => item.kind === 'missing_index')).toBe(false);
  });

  it('ClickHouse 只给建议文本，不生成不适用的 DDL', () => {
    const chPlan = normalizePlan('clickhouse', [{ explain: 'Full scan' }]);
    const result = suggestIndexes({
      dialect: 'clickhouse',
      sql: 'SELECT * FROM orders WHERE status = 1',
      plan: chPlan,
      indexesByTable: {}
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((item) => item.createSql === undefined)).toBe(true);
  });
});
