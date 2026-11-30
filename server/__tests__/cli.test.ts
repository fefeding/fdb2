import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseArgs, parseKvList, splitCsv } from '../cli/parse';
import { humanizeResult, renderTable } from '../cli/format';
import { run, VERSION } from '../cli/main';

describe('CLI - 参数解析', () => {
  it('支持 --k v、--k=v、-a v 与重复 list 参数', () => {
    const { pos, values } = parseArgs(
      ['select', '--conn', 'c1', '--limit=10', '-dry', '--filter', 'a=1', '--filter', 'b=2', '--', '--raw'],
      [{ name: 'filter', type: 'list' }]
    );

    expect(pos).toEqual(['select', '--raw']);
    expect(values).toMatchObject({
      conn: 'c1',
      limit: 10,
      'dry-run': true,
      filter: ['a=1', 'b=2']
    });
  });

  it('布尔选项的 =false/=0 关闭开关，普通布尔值不吞掉下一个参数', () => {
    expect(parseArgs(['--json=false', '--write=0', '--quiet', 'next']).values).toMatchObject({
      json: false,
      write: false,
      quiet: true
    });
    expect(parseArgs(['--quiet', 'next']).pos).toEqual(['next']);
  });

  it('整数与 JSON 选项校验失败时抛 PARAM_ERROR', () => {
    expect(() => parseArgs(['--limit', 'abc'])).toThrow(/需要整数/);
    expect(() => parseArgs(['--limit', '3.9'])).not.toThrow();
    expect(() => parseArgs(['--foo', 'bar'])).toThrow(/未知选项: --foo/);
    expect(() => parseArgs(['--conn'])).toThrow(/缺少值/);
  });

  it('parseKvList 做类型推断并拒绝非 k=v 格式，splitCsv 去空白', () => {
    expect(parseKvList(['a=1', 'b=true', 'c=false', 'd=hello', 'e=1.5'])).toEqual({
      a: 1,
      b: true,
      c: false,
      d: 'hello',
      e: 1.5
    });
    expect(() => parseKvList(['bad'])).toThrow(/应为 k=v/);
    expect(splitCsv(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(splitCsv(undefined)).toEqual([]);
  });
});

describe('CLI - 输出格式化', () => {
  it('renderTable 按列宽对齐，空行返回提示', () => {
    expect(renderTable(['a', 'bb'], [])).toBe('(空)');
    expect(renderTable(['a', 'bb'], [['1', '2'], ['333', '4']])).toBe(
      'a    bb\n---  --\n1    2 \n333  4 '
    );
  });

  it('连接列表标记默认连接，类型列表标记 experimental', () => {
    expect(humanizeResult('conn:list', { connections: [
      { name: 'local', type: 'sqlite', isDefault: true, host: '' },
      { name: 'remote', type: 'mongodb', enabled: false }
    ] })).toContain('* local');
    expect(humanizeResult('types', { types: [
      { type: 'mysql', label: 'MySQL' },
      { type: 'sap', label: 'SAP HANA', experimental: true }
    ] })).toBe('- mysql (MySQL)\n- sap (SAP HANA) [experimental]');
  });

  it('超过 50 行时提示已省略，dry-run 输出确认令牌', () => {
    const rows = Array.from({ length: 51 }, (_, i) => ({ id: i }));
    expect(humanizeResult('rows:list', { table: 't', data: rows })).toContain('已省略');

    const dryRun = humanizeResult('drop', { dryRun: true, sql: 'DROP TABLE t', token: 'tok', estimatedRows: 7 });
    expect(dryRun).toContain('(dry-run 预演，未执行)');
    expect(dryRun).toContain('confirmToken: tok');
    expect(dryRun).toContain('预计影响 7 行');
  });
});

describe('CLI - 命令分发与错误处理', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function captureOutput() {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    return {
      stdout: () => stdout.mock.calls.map((c) => String(c[0])).join(''),
      stderr: () => stderr.mock.calls.map((c) => String(c[0])).join('')
    };
  }

  it('help 与 version 走直通输出', async () => {
    const out = captureOutput();
    expect(await run(['help'])).toBe(0);
    expect(out.stdout()).toContain('fdb2');

    vi.clearAllMocks();
    expect(await run(['--version'])).toBe(0);
    expect(out.stdout().trim()).toBe(VERSION);
  });

  it('未知命令与缺参命令返回退出码 2', async () => {
    const out = captureOutput();
    expect(await run(['bogus'])).toBe(2);
    expect(out.stderr()).toContain('错误 [UNKNOWN_COMMAND]: 未知命令: bogus');
    expect(out.stderr()).toContain('提示:');

    expect(await run(['backup'])).toBe(2);
    expect(out.stderr()).toContain('错误 [PARAM_ERROR]: backup <db> [--out <dir>]');

    expect(await run(['restore', 'db'])).toBe(2);
    expect(out.stderr()).toContain('restore <db> --file <path>');
  });

  it('--json 模式下错误输出结构化 JSON', async () => {
    const out = captureOutput();
    // 全局开关必须跟在命令之后；放在最前面会被 runCommand 当成命令名
    expect(await run(['bogus', '--json'])).toBe(2);
    const payload = JSON.parse(out.stdout());
    expect(payload).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_COMMAND', message: '未知命令: bogus' }
    });
    expect(payload.error.hint).toBeTruthy();
  });
});
