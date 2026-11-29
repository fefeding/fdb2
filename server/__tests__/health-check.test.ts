import { describe, expect, it, vi } from 'vitest';
import { getHealthCheckMode } from '../core/dialect';
import { DatabaseService } from '../service/database/database.service';

describe('getHealthCheckMode', () => {
  it('对支持只读完整性检查的方言返回 integrity', () => {
    for (const kind of ['mysql', 'sqlite', 'mssql', 'mongodb']) {
      expect(getHealthCheckMode(kind)).toBe('integrity');
    }
  });

  it('PostgreSQL 系列只做索引有效性检查', () => {
    expect(getHealthCheckMode('postgres')).toBe('index-only');
    expect(getHealthCheckMode('cockroachdb')).toBe('index-only');
  });

  it('其余方言明确降级，不谎报完整性检查', () => {
    for (const kind of ['oracle', 'clickhouse', 'sap']) {
      expect(getHealthCheckMode(kind)).toBe('unsupported');
    }
  });
});

describe('checkDatabaseHealth', () => {
  it('MySQL CHECK TABLE 返回 error 行时判为错误，不因不抛异常误报 healthy', async () => {
    const service = new DatabaseService() as any;
    const ds = {
      options: { type: 'mysql' },
      query: vi.fn().mockResolvedValue([
        { Table: 'db.users', Op: 'check', Msg_type: 'error', Msg_text: 'Table is marked as crashed' }
      ])
    };
    service.connectionService = { getActiveConnection: vi.fn().mockResolvedValue(ds) };
    service.getDatabaseService = () => ({
      testConnection: vi.fn().mockResolvedValue(true),
      getTables: vi.fn().mockResolvedValue([{ name: 'users' }]),
      getIndexes: vi.fn().mockResolvedValue([])
    });

    const report = await service.checkDatabaseHealth('conn', 'db');
    const integrity = report.checks.find((check: any) => check.checkKey === 'table_integrity');
    expect(integrity?.status).toBe('error');
    expect(integrity?.detail?.reasonCode).toBe('MYSQL_CHECK_TABLE_ERROR');
    expect(integrity?.detail?.reason).toContain('crashed');
    expect(report.summary.error).toBe(1);
  });

  it('表清单失败时跳过依赖检查，不继续报 healthy', async () => {
    const service = new DatabaseService() as any;
    const ds = { options: { type: 'mysql' }, query: vi.fn() };
    service.connectionService = { getActiveConnection: vi.fn().mockResolvedValue(ds) };
    service.getDatabaseService = () => ({
      testConnection: vi.fn().mockResolvedValue(true),
      getTables: vi.fn().mockRejectedValue(new Error('tables unavailable')),
      getIndexes: vi.fn()
    });

    const report = await service.checkDatabaseHealth('conn', 'db');
    expect(report.checks.find((check: any) => check.checkKey === 'index_stats')).toMatchObject({
      status: 'skipped', detail: { reasonCode: 'TABLE_LIST_UNAVAILABLE' }
    });
    expect(report.checks.find((check: any) => check.checkKey === 'table_integrity')).toMatchObject({
      status: 'skipped', detail: { reasonCode: 'TABLE_LIST_UNAVAILABLE' }
    });
    expect(report.overallStatus).toBe('error');
  });
});
