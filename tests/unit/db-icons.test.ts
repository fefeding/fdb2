import { describe, expect, it, vi } from 'vitest';

const parsed: string[] = [];

vi.mock(
  'vscode',
  () => ({
    Uri: {
      parse: (value: string) => {
        parsed.push(value);
        return { value, toString: () => value };
      }
    }
  }),
  { virtual: true }
);

import { dbBadgeIcon } from '../../packages/vscode/src/providers/db-icons';

function svgOf(type: string): string {
  const uri: any = dbBadgeIcon(type);
  const encoded = String(uri.value).split(',')[1];
  return Buffer.from(encoded, 'base64').toString('utf8');
}

describe('VSCode 连接树徽章图标', () => {
  it('已登记类型使用预设字母与配色', () => {
    const svg = svgOf('mysql');
    expect(svg).toContain('fill="#00758F"');
    expect(svg).toContain('>M</text>');
    expect(svg).toContain('font-size="9"');
  });

  it('双字母徽章缩小字号，浅色底使用深色文字', () => {
    const svg = svgOf('clickhouse');
    expect(svg).toContain('>CH</text>');
    expect(svg).toContain('font-size="7"');
    expect(svg).toContain('fill="#1A1A1A"');
  });

  it('未知类型取首字母，空类型回退到 D', () => {
    expect(svgOf('redis')).toContain('>R</text>');
    expect(svgOf('redis')).toContain('fill="#6E7681"');
    expect(svgOf('')).toContain('>D</text>');
  });

  it('类型大小写不敏感且结果被缓存', () => {
    const before = parsed.length;
    const first = dbBadgeIcon('OrAcLe');
    const second = dbBadgeIcon('oracle');
    expect(first).toBe(second);
    expect(parsed.length).toBe(before + 1);
    expect(dbBadgeIcon('postgres')).not.toBe(first);
  });
});
