import { describe, expect, it } from 'vitest';

import { normalizeQueryResult, normalizeResult } from '../../packages/vscode/src/protocol';

describe('VSCode 消息协议 - normalizeResult', () => {
  it('对象数组按首行键生成列，缺失字段为 undefined', () => {
    expect(normalizeResult([{ id: 1, name: 'a' }, { id: 2 }])).toEqual({
      columns: ['id', 'name'],
      rows: [[1, 'a'], [2, undefined]]
    });
  });

  it('二维数组自动生成 column1..n', () => {
    expect(normalizeResult([[1, 'a'], [2, 'b']])).toEqual({
      columns: ['column1', 'column2'],
      rows: [[1, 'a'], [2, 'b']]
    });
  });

  it('标量数组与单个标量统一放进 result 列', () => {
    expect(normalizeResult([1, 2])).toEqual({ columns: ['result'], rows: [[1], [2]] });
    expect(normalizeResult(42)).toEqual({ columns: ['result'], rows: [[42]] });
    expect(normalizeResult([])).toEqual({ columns: ['result'], rows: [] });
  });
});

describe('VSCode 消息协议 - normalizeQueryResult', () => {
  it('SELECT 行集保留列与行数，并带上执行耗时', () => {
    expect(normalizeQueryResult([{ id: 1 }], 12)).toEqual({
      columns: ['id'],
      rows: [[1]],
      rowCount: 1,
      executionTime: 12
    });
  });

  it('写操作 OkPacket 输出影响行数与 insertId', () => {
    expect(normalizeQueryResult({ affectedRows: 3, insertId: 9, message: 'ok' }, 5)).toEqual({
      columns: ['affectedRows', 'insertId', 'message'],
      rows: [[3, 9, 'ok']],
      rowCount: 1,
      executionTime: 5,
      message: '影响行数: 3'
    });
  });

  it('缺少 affectedRows/insertId 的写操作对象用 0 和空串兜底', () => {
    const result = normalizeQueryResult({ insertId: 7 }, 1);
    expect(result.rows).toEqual([[0, 7, '']]);
    expect(result.message).toBe('影响行数: 0');
  });

  it('非数组普通对象落到 result 列，标量返回 OK 文案', () => {
    expect(normalizeQueryResult({ a: 1 }, 2)).toMatchObject({
      columns: ['result'],
      rows: [[{ a: 1 }]],
      rowCount: 1
    });
    expect(normalizeQueryResult('hello', 3)).toEqual({
      columns: ['result'],
      rows: [['hello']],
      rowCount: 1,
      executionTime: 3,
      message: 'OK'
    });
  });
});
