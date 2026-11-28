import { describe, expect, it } from 'vitest';
import {
  buildRemoteHeaders,
  chainFromHeaders,
  extractConnId,
  hasProxyLoop,
  isProxyHopLimitReached,
  splitProxyId
} from '../index';

describe('health 路由连接 id 提取', () => {
  it('body 为空时从 health 路径读取复合 id', () => {
    expect(extractConnId('/api/database/health/A::B::C/db', {})).toBe('A::B::C');
    expect(extractConnId('/api/database/health/plain-id', {})).toBe('plain-id');
  });

  it('body.id 保持旧优先级，普通 id 兼容', () => {
    expect(extractConnId('/api/database/health/A::B/db', { id: 'C::D' })).toBe('C::D');
    expect(extractConnId('/api/database/health', { id: 'plain-id' })).toBe('plain-id');
    expect(extractConnId('/api/database/health', {})).toBeUndefined();
  });
});

describe('多级远程代理', () => {
  it('复合 id 只拆第一段，保留后续链路（A::B::C）', () => {
    expect(splitProxyId('A::B::C')).toEqual({ proxyId: 'A', remoteConnId: 'B::C' });
    expect(splitProxyId('A::conn')).toEqual({ proxyId: 'A', remoteConnId: 'conn' });
  });

  it('非复合 id 与空前缀不被误判', () => {
    expect(splitProxyId('conn')).toBeNull();
    expect(splitProxyId('::conn')).toBeNull();
  });

  it('链路头按逗号拆分并去除空白，缺失时返回空数组', () => {
    expect(chainFromHeaders({ 'x-db-tool-proxy-chain': 'http://a, http://b ,http://c' })).toEqual([
      'http://a',
      'http://b',
      'http://c'
    ]);
    expect(chainFromHeaders({})).toEqual([]);
    expect(chainFromHeaders(undefined)).toEqual([]);
  });

  it('链路头构造包含令牌与已访问 URL，且不重复旧版 proxy 标记', () => {
    expect(buildRemoteHeaders(
      { options: { remoteUrl: 'http://a', remoteToken: 'secret' } },
      { proxyMarker: false, chain: ['http://a', 'http://b'] }
    )).toEqual({
      'x-db-tool-token': 'secret',
      'x-db-tool-proxy-chain': 'http://a,http://b'
    });
    expect(buildRemoteHeaders({ options: {} })).toEqual({ 'x-db-tool-proxy': '1' });
  });

  it('纯判断覆盖代理环路与 5 跳上限', () => {
    expect(hasProxyLoop('http://a', ['http://a', 'http://b'])).toBe(true);
    expect(hasProxyLoop('http://c', ['http://a', 'http://b'])).toBe(false);
    expect(isProxyHopLimitReached(['1', '2', '3', '4', '5'])).toBe(true);
    expect(isProxyHopLimitReached(['1', '2', '3', '4'])).toBe(false);
  });
});
