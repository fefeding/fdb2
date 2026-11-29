import { describe, expect, it, vi } from 'vitest';
import { isSafeReadOnlySql, stripSqlLiteralsAndComments } from '../core/sql-safety';
import { DatabaseService } from '../service/database/database.service';

describe('isSafeReadOnlySql', () => {
  it('允许普通只读查询', () => {
    expect(isSafeReadOnlySql('SELECT * FROM users')).toBe(true);
    expect(isSafeReadOnlySql('WITH t AS (SELECT 1) SELECT * FROM t')).toBe(true);
    expect(isSafeReadOnlySql('SHOW TABLES')).toBe(true);
  });

  it('拒绝任何分号，包括注释后的第二条语句', () => {
    expect(isSafeReadOnlySql('SELECT 1; DROP TABLE users')).toBe(false);
    expect(isSafeReadOnlySql('SELECT 1; /*c*/ DROP TABLE users')).toBe(false);
    expect(isSafeReadOnlySql('SELECT 1; -- comment\nDROP TABLE users')).toBe(false);
  });

  it('拒绝 data-modifying CTE 和 EXPLAIN ANALYZE', () => {
    expect(isSafeReadOnlySql('WITH x AS (DELETE FROM users RETURNING *) SELECT 1')).toBe(false);
    expect(isSafeReadOnlySql('EXPLAIN ANALYZE SELECT * FROM users')).toBe(false);
    expect(isSafeReadOnlySql('SELECT * FROM users INTO new_table')).toBe(false);
  });

  it('字符串里的关键字不应误判', () => {
    expect(isSafeReadOnlySql("SELECT * FROM users WHERE name = 'DELETE'")).toBe(true);
    expect(stripSqlLiteralsAndComments("SELECT 'DROP TABLE x' -- DELETE")).toBe('SELECT   ');
  });

  it('explainQuery 在建立连接前拒绝绕过语句', async () => {
    const service = new DatabaseService() as any;
    service.connectionService = { getActiveConnection: vi.fn() };
    const result = await service.explainQuery('conn', 'SELECT 1; /*c*/ DROP TABLE users');
    expect(result.supported).toBe(false);
    expect(service.connectionService.getActiveConnection).not.toHaveBeenCalled();
  });
});
