import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const launcher = path.resolve(process.cwd(), 'bin', 'fdb2.js');

function runFdb2(dataDir: string, args: string[]) {
  return spawnSync(process.execPath, [launcher, ...args], {
    env: { ...process.env, DB_TOOL_DATA_DIR: dataDir },
    encoding: 'utf8'
  });
}

describe('fdb2 启动器 - 本地配置与令牌', () => {
  let dataDir = '';

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-launcher-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('token set 写入本地配置并提示下次启动生效', () => {
    const result = runFdb2(dataDir, ['token', 'set', 'secret-123']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('远程访问令牌已保存到本地配置文件');
    expect(result.stdout).toContain('fdb2 start');

    const config = JSON.parse(fs.readFileSync(path.join(dataDir, 'fdb2.config.json'), 'utf8'));
    expect(config.remoteToken).toBe('secret-123');
  });

  it('token get 与 view 都打印已保存令牌', () => {
    runFdb2(dataDir, ['token', 'set', 'secret-123']);
    expect(runFdb2(dataDir, ['token', 'get']).stdout.trim()).toBe('secret-123');
    expect(runFdb2(dataDir, ['token', 'view']).stdout.trim()).toBe('secret-123');
  });

  it('未设置令牌时给出提示而不是报错', () => {
    const result = runFdb2(dataDir, ['token', 'get']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('尚未设置远程访问令牌');
  });

  it('缺少令牌值或子命令非法时退出码为 1 并打印用法', () => {
    const missing = runFdb2(dataDir, ['token', 'set']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('用法: fdb2 token set <token>');

    const unknown = runFdb2(dataDir, ['token', 'bogus']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('用法: fdb2 token set <token> | fdb2 token get');
  });

  it('token 命令不会启动服务端进程', () => {
    const before = fs.readdirSync(dataDir);
    runFdb2(dataDir, ['token', 'set', 'abc']);
    const after = fs.readdirSync(dataDir);
    expect(after.filter((f) => !before.includes(f))).toEqual(['fdb2.config.json']);
  });
});
