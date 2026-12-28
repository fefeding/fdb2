/**
 * 服务端轻量双语支持：按请求携带的语言返回中文或英文提示。
 * 未指定语言时默认中文，保持既有客户端/测试行为不变。
 */

export type ServerLocale = 'zh-CN' | 'en-US';

export function resolveLocale(headers?: any, body?: any): ServerLocale {
  // 只信任前端显式携带的语言，避免浏览器默认 Accept-Language 覆盖应用内语言选择
  const raw = String(
    headers?.['x-app-locale'] ||
      headers?.['X-App-Locale'] ||
      body?.__locale ||
      ''
  );
  if (/^en/i.test(raw)) return 'en-US';
  return 'zh-CN';
}

export function tr(locale: ServerLocale | undefined, zh: string, en: string): string {
  return locale === 'en-US' ? en : zh;
}
