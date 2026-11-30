import { describe, expect, it, vi } from 'vitest';
import { OracleService } from '../service/database/oracle.service';

describe('Oracle info queries (regression)', () => {
  it('getTableData qualifies table with schema and normalizes row keys', async () => {
    const service = new OracleService();
    const calls: Array<{ sql: string; params?: any[] }> = [];
    const dataSource = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        calls.push({ sql, params });
        if (sql.includes('COUNT(*)')) return [{ TOTAL: 7 }];
        return [{ ID: 1, NAME: 'Alice' }];
      })
    } as any;

    const result = await service.getTableData(dataSource, 'DB_TEST', 'T_TEST', 2, 10, undefined, 'id DESC');

    expect(calls[0].sql).toContain('SELECT * FROM "DB_TEST"."T_TEST"');
    expect(calls[0].sql).toContain('OFFSET 10 ROWS FETCH NEXT 10 ROWS ONLY');
    expect(calls[0].sql).toContain('ORDER BY id DESC');
    expect(calls[1].sql).toContain('SELECT COUNT(*) as "total" FROM "DB_TEST"."T_TEST"');
    expect(result).toEqual({ data: [{ id: 1, name: 'Alice' }], total: 7 });
  });

  it('export page query qualifies table with schema (ORA-00942 regression)', () => {
    const service = new OracleService();
    const query = (service as any).buildExportPageQuery('T_AI_APPLICATION', ['ID', 'NAME'], 0, 100, 'APP_SCHEMA');
    expect(query).toContain('FROM "APP_SCHEMA"."T_AI_APPLICATION"');
    expect(query).not.toContain('FROM "T_AI_APPLICATION"');
    // databaseName 为空时回退到登录账号的 USER 语义，而不是写死某个 schema
    const noSchema = (service as any).buildExportPageQuery('T_AI_APPLICATION', ['ID'], 0, 100);
    expect(noSchema).toContain('FROM "T_AI_APPLICATION"');
  });

  it('getIndexes uses three positional binds for three placeholders', async () => {
    const service = new OracleService();
    let captured: { sql: string; params?: any[] } | undefined;
    const dataSource = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        captured = { sql, params };
        return [];
      })
    } as any;

    await service.getIndexes(dataSource, 'DB_TEST', 'T_TEST');

    expect(captured!.sql).toContain('owner = :3');
    expect(captured!.params).toEqual(['DB_TEST', 'T_TEST', 'DB_TEST']);
    const sqlWithoutComments = captured!.sql.replace(/--[^\n]*/g, '');
    const placeholders = sqlWithoutComments.match(/:\d+/g) || [];
    expect(placeholders).toHaveLength(captured!.params!.length);
  });
});
