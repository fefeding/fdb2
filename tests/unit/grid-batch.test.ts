import { describe, expect, it } from 'vitest';
import { buildRowWhere, cellValuesEqual, parsePastedTable } from '@/platform/database/utils/grid-batch';
import type { ColumnEntity } from '@/typings/database';

function col(name: string, type = 'varchar(50)', isPrimary = false): ColumnEntity {
  return { name, type, isPrimary } as ColumnEntity;
}

describe('grid-batch - buildRowWhere', () => {
  it('有主键时只用主键列', () => {
    const where = buildRowWhere({ id: 7, name: 'a', note: null }, [col('id', 'int', true), col('name'), col('note')]);
    expect(where).toEqual({ id: 7 });
  });

  it('无主键时用整行等值条件，NULL 列显式带上（后端渲染为 IS NULL）', () => {
    const columns = [col('a', 'int'), col('b'), col('c')];
    const where = buildRowWhere({ a: 1, b: null, c: 'x' }, columns);
    expect(where).toEqual({ a: 1, b: null, c: 'x' });
  });

  it('无主键且整行全为 NULL 仍生成条件；undefined 列不参与', () => {
    const columns = [col('a', 'int'), col('b')];
    expect(buildRowWhere({ a: null, b: null }, columns)).toEqual({ a: null, b: null });
    expect(buildRowWhere({ a: undefined }, columns)).toBeNull();
  });

  it('行数据缺失时返回 null', () => {
    expect(buildRowWhere(undefined, [col('id', 'int', true)])).toBeNull();
    expect(buildRowWhere({}, [])).toBeNull();
  });
});

describe('grid-batch - cellValuesEqual', () => {
  it('数字类型按数值比较，字符串按字面比较', () => {
    expect(cellValuesEqual('1', 1, col('n', 'int'))).toBe(true);
    expect(cellValuesEqual('1.0', 1, col('n', 'decimal(10,2)'))).toBe(true);
    expect(cellValuesEqual('01', 1, col('s'))).toBe(false);
    expect(cellValuesEqual('a', 'b', col('s'))).toBe(false);
  });

  it('null 与 undefined 视为相等，与非空值不等', () => {
    expect(cellValuesEqual(null, undefined, col('s'))).toBe(true);
    expect(cellValuesEqual(null, '', col('s'))).toBe(false);
    expect(cellValuesEqual(null, 0, col('n', 'int'))).toBe(false);
  });

  it('对象/JSON 按序列化内容比较', () => {
    expect(cellValuesEqual({ a: 1 }, { a: 1 }, col('j', 'json'))).toBe(true);
    expect(cellValuesEqual({ a: 1 }, { a: 2 }, col('j', 'json'))).toBe(false);
  });
});

describe('grid-batch - parsePastedTable', () => {
  it('Tab 分隔解析为 TSV，保留空单元格', () => {
    expect(parsePastedTable('1\t\tthree\n4\t5\t6')).toEqual([
      ['1', '', 'three'],
      ['4', '5', '6']
    ]);
  });

  it('无 Tab 时按 CSV 解析，支持引号内的逗号', () => {
    expect(parsePastedTable('a,"b,c",d\ne,f,g')).toEqual([
      ['a', 'b,c', 'd'],
      ['e', 'f', 'g']
    ]);
  });
});
