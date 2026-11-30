import { describe, expect, it } from 'vitest';
import { normalizePlan, toPlanRows } from '../core/query-plan';

describe('normalizePlan', () => {
  it('MySQL: 标记全表扫描、filesort 并按 id 建树', () => {
    const result = normalizePlan('mysql', [
      { id: 1, select_type: 'SIMPLE', table: 'orders', type: 'ALL', possible_keys: null, key: null, rows: 120000, Extra: 'Using where; Using filesort' },
      { id: 2, select_type: 'SIMPLE', table: 'users', type: 'ref', possible_keys: 'PRIMARY', key: 'PRIMARY', rows: 1, Extra: '' }
    ]);
    expect(result.root?.label).toContain('orders');
    expect(result.root?.children[0]?.relation).toBe('users');
    expect(result.nodeCount).toBe(2);
    expect(result.issues.map((issue) => issue.kind)).toEqual(expect.arrayContaining(['full_scan', 'filesort', 'high_cost']));
    expect(result.issues.find((issue) => issue.kind === 'filesort')?.severity).toBe('high');
  });

  it('PostgreSQL: 解析 FORMAT JSON 的嵌套 Plans', () => {
    const plan = [{
      'QUERY PLAN': [{
        Plan: {
          'Node Type': 'Seq Scan',
          'Relation Name': 'orders',
          'Alias': 'o',
          'Plan Rows': 100,
          'Actual Rows': 5000,
          'Total Cost': 1234.5,
          Filter: '(status = 1)',
          Plans: [{ 'Node Type': 'Sort', 'Sort Method': 'external merge Disk', 'Plan Rows': 10, Plans: [] }]
        }
      }]
    }];
    expect(toPlanRows(plan)).toHaveLength(1);
    const result = normalizePlan('postgres', plan);
    expect(result.root?.operation).toBe('Seq Scan');
    expect(result.root?.indexName).toBeUndefined();
    expect(result.root?.children[0]?.operation).toBe('Sort');
    expect(result.issues.map((issue) => issue.kind)).toEqual(expect.arrayContaining(['full_scan', 'filesort', 'stale_stats']));
  });

  it('SQLite: 按 parent 组装树并识别 USING INDEX', () => {
    const result = normalizePlan('sqlite', [
      { id: 1, parent: 0, notused: 0, detail: 'SEARCH orders USING INDEX idx_status (status=?)' },
      { id: 2, parent: 1, notused: 0, detail: 'USE TEMP B-TREE FOR ORDER BY' }
    ]);
    expect(result.root?.indexName).toBe('idx_status');
    expect(result.root?.children[0]?.operation).toBe('USE');
    expect(result.issues.some((issue) => issue.kind === 'filesort')).toBe(true);
    expect(result.issues.some((issue) => issue.kind === 'full_scan')).toBe(false);
  });

  it('ClickHouse: 按缩进还原层级', () => {
    const result = normalizePlan('clickhouse', [
      { explain: 'Expression ((Projection + Before ORDER BY))' },
      { explain: '  Filter (status = 1)' },
      { explain: '    Full scan' }
    ]);
    expect(result.root?.children).toHaveLength(1);
    expect(result.root?.children[0]?.children[0]?.operation).toBe('Full');
    expect(result.issues.some((issue) => issue.kind === 'full_scan')).toBe(true);
  });

  it('未知方言返回空树但保留原始行数', () => {
    const result = normalizePlan('mongodb', [{ stage: 'COLLSCAN' }]);
    expect(result.root).toBeNull();
    expect(result.rawRows).toBe(1);
  });
});
