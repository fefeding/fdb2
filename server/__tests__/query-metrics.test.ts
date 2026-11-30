import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aggregateSlowQueries, clearSlowQueries, listSlowQueries, recordQuery, redactSqlForMetrics } from '../core/query-metrics';
import { DatabaseService } from '../service/database/database.service';

describe('query-metrics', () => {
  beforeEach(() => {
    clearSlowQueries();
  });

  it('只返回满足最小耗时和连接条件的采样，并按耗时倒序', () => {
    recordQuery({
      connectionId: 'a', dialect: 'mysql', sql: 'SELECT 1', type: 'select',
      durationMs: 100, success: true, rowCount: 1, source: 'editor'
    });
    recordQuery({
      connectionId: 'b', dialect: 'mysql', sql: 'SELECT 2', type: 'select',
      durationMs: 3000, success: true, rowCount: 1, source: 'editor'
    });
    recordQuery({
      connectionId: 'a', dialect: 'mysql', sql: 'SELECT 3', type: 'select',
      durationMs: 2500, success: true, rowCount: 1, source: 'editor'
    });

    const rows = listSlowQueries({ connectionId: 'a', minDurationMs: 2000 });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.durationMs).toBe(2500);
    expect(listSlowQueries({ minDurationMs: 2000 })).toHaveLength(2);
  });

  it('按连接清空，不影响其他连接', () => {
    recordQuery({
      connectionId: 'a', dialect: 'sqlite', sql: 'SELECT 1', type: 'select',
      durationMs: 1, success: true, rowCount: 1, source: 'editor'
    });
    recordQuery({
      connectionId: 'b', dialect: 'sqlite', sql: 'SELECT 2', type: 'select',
      durationMs: 1, success: true, rowCount: 1, source: 'editor'
    });

    expect(clearSlowQueries('a')).toBe(1);
    expect(listSlowQueries()).toHaveLength(1);
    expect(listSlowQueries()[0]?.connectionId).toBe('b');
  });

  it('SQL 文本被截断，避免长语句占用过多内存', () => {
    recordQuery({
      connectionId: 'a', dialect: 'mysql', sql: 'x'.repeat(5000), type: 'other',
      durationMs: 1, success: true, rowCount: null, source: 'internal'
    });
    expect(listSlowQueries()[0]?.sql).toHaveLength(2000);
  });

  it('字符串字面量和注释在采样前被脱敏', () => {
    const redacted = redactSqlForMetrics("SELECT * FROM users WHERE name = 'alice' /* secret */");
    expect(redacted).toContain('SELECT * FROM users WHERE name = ?');
    expect(redacted).not.toContain('alice');
    expect(redacted).not.toContain('secret');

    recordQuery({
      connectionId: 'a', dialect: 'mysql', sql: "SELECT * FROM users WHERE name = 'alice'", type: 'select',
      durationMs: 5000, success: true, rowCount: 1, source: 'editor'
    });
    expect(listSlowQueries()[0]?.sql).not.toContain('alice');
  });

  it('limit 与 minDurationMs 被限幅，按耗时而非插入顺序排序', () => {
    recordQuery({
      connectionId: 'a', dialect: 'mysql', sql: 'SELECT 1', type: 'select',
      durationMs: 10, success: true, rowCount: 1, source: 'editor'
    });
    recordQuery({
      connectionId: 'a', dialect: 'mysql', sql: 'SELECT 2', type: 'select',
      durationMs: 5000, success: true, rowCount: 1, source: 'editor'
    });

    expect(listSlowQueries({ limit: 9999 })).toHaveLength(2);
    expect(listSlowQueries({ minDurationMs: -100 })).toHaveLength(2);
    expect(listSlowQueries()[0]?.durationMs).toBe(5000);
  });

  it('按脱敏 SQL 聚合归因，给出次数、均值与 p95', () => {
    for (const [duration, timestamp] of [
      [100, '2026-01-01T00:00:00.000Z'],
      [300, '2026-01-01T00:00:01.000Z'],
      [2000, '2026-01-01T00:00:02.000Z']
    ] as const) {
      recordQuery({
        connectionId: 'agg', dialect: 'mysql', sql: 'SELECT * FROM orders WHERE id = 42', type: 'select',
        timestamp, durationMs: duration, success: true, rowCount: 1, source: 'editor'
      });
    }
    const result = aggregateSlowQueries('agg');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      sql: 'SELECT * FROM orders WHERE id = ?', count: 3, maxMs: 2000, avgMs: 800, p95Ms: 2000
    });
  });

  it('表数据 CRUD/DDL 经 executeQuery 时也会进入采样', async () => {
    const service = new DatabaseService() as any;
    service.connectionService = {
      getActiveConnection: vi.fn(async () => ({ options: { type: 'mysql' } }))
    };
    service.getDatabaseService = vi.fn(() => ({ executeQuery: vi.fn(async () => []) }));

    await service.executeQuery('conn-write', 'UPDATE users SET active = 1 WHERE id = 7', 'demo');

    expect(listSlowQueries({ connectionId: 'conn-write' })[0]).toMatchObject({
      type: 'write',
      source: 'internal',
      sql: 'UPDATE users SET active = ? WHERE id = ?'
    });
  });
});
