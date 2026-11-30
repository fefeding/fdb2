import { describe, expect, it } from 'vitest';
import {
  compareCrossDbTable,
  matchCrossDbTables,
  summarizeCrossDbDiff,
  type CrossDbTableInput
} from '../core/schema/cross-db-diff';

function table(name: string, columns: Array<[string, string, boolean?]>): CrossDbTableInput {
  return {
    name,
    columns: columns.map(([columnName, type, primary]) => ({
      name: columnName,
      type,
      nullable: !primary,
      isPrimary: !!primary
    }))
  };
}

describe('matchCrossDbTables', () => {
  it('跨方言按小写表名配对，保留两侧独有表', () => {
    const pairs = matchCrossDbTables(
      [table('Users', [['id', 'INTEGER', true]]), table('Orders', [['id', 'INTEGER', true]])],
      [table('users', [['id', 'INTEGER', true]]), table('Logs', [['id', 'INTEGER', true]])]
    );
    expect(pairs).toHaveLength(3);
    expect(pairs[0]?.source?.name).toBe('Users');
    expect(pairs[0]?.target?.name).toBe('users');
    expect(pairs[1]?.target).toBeNull();
    expect(pairs[2]?.source).toBeNull();
  });
});

describe('compareCrossDbTable', () => {
  it('源库独有表按目标方言生成 CREATE TABLE', () => {
    const result = compareCrossDbTable(
      table('users', [['id', 'INTEGER', true], ['name', 'VARCHAR']]),
      null,
      'sqlite'
    );
    expect(result.status).toBe('source_only');
    expect(result.statements.join('\n')).toContain('CREATE TABLE');
    expect(result.statements.join('\n')).toContain('INTEGER');
  });

  it('目标库独有表不生成 DROP', () => {
    const result = compareCrossDbTable(
      null,
      table('users', [['id', 'INTEGER', true]]),
      'mysql'
    );
    expect(result.status).toBe('target_only');
    expect(result.statements).toEqual([]);
  });

  it('同名表按目标方言生成 ALTER，差异进入 changeSet', () => {
    const result = compareCrossDbTable(
      table('users', [['id', 'INTEGER', true], ['name', 'VARCHAR']]),
      table('users', [['id', 'INTEGER', true], ['name', 'VARCHAR'], ['email', 'VARCHAR']]),
      'mysql'
    );
    expect(result.status).toBe('matched');
    expect(result.changeSet?.added.map((column) => column.name)).toEqual(['email']);
    expect(result.statements.join('\n')).toContain('email');
    expect(result.error).toBeUndefined();
  });

  it('两侧表名大小写不同不生成 RENAME TABLE', () => {
    const result = compareCrossDbTable(
      table('Users', [['id', 'INTEGER', true]]),
      table('users', [['id', 'INTEGER', true]]),
      'mysql'
    );
    expect(result.changeSet?.rename).toBeNull();
    expect(result.statements.join('\n')).not.toContain('RENAME TABLE');
  });

  it('疑似跨库改名只提示、不生成会毁数据的改名语句', () => {
    const result = compareCrossDbTable(
      table('users', [['id', 'INTEGER', true], ['user', 'VARCHAR']]),
      table('users', [['id', 'INTEGER', true], ['username', 'VARCHAR']]),
      'postgres'
    );
    expect(result.changeSet?.renamed).toHaveLength(1);
    expect(result.statements).toEqual([]);
    expect(result.error).toContain('疑似列改名');
  });
});

describe('summarizeCrossDbDiff', () => {
  it('分别统计匹配、独有、变更与错误', () => {
    const comparisons = [
      compareCrossDbTable(table('a', [['id', 'INTEGER', true]]), table('a', [['id', 'INTEGER', true]]), 'mysql'),
      compareCrossDbTable(table('b', [['id', 'INTEGER', true]]), null, 'mysql'),
      compareCrossDbTable(null, table('c', [['id', 'INTEGER', true]]), 'mysql')
    ];
    expect(summarizeCrossDbDiff(comparisons)).toMatchObject({
      total: 3, matched: 1, sourceOnly: 1, targetOnly: 1, identical: 1, errors: 0
    });
  });
});
