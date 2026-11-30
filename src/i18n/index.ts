import { createI18n } from 'vue-i18n';
import zhCN from './locales/zh-CN';
import enUS from './locales/en-US';

export type AppLocale = 'zh-CN' | 'en-US';

const LOCALE_KEY = 'app-locale';

/** 用户手动切换过的语言（最高优先级）；未切换过返回 null。 */
function getSavedLocale(): AppLocale | null {
  try {
    const saved = localStorage.getItem(LOCALE_KEY);
    if (saved === 'zh-CN' || saved === 'en-US') return saved;
  } catch {
    // webview 中 localStorage 可能受限，忽略即可
  }
  return null;
}

/**
 * 根据宿主/系统语言推断初始语言：zh* 用中文，其余一律英文兜底。
 * VSCode webview 由扩展宿主注入 window.__SYSTEM_LOCALE__（vscode.env.language）；
 * 桌面端 / 浏览器用 navigator.language。
 */
export function detectSystemLocale(): AppLocale {
  let raw = '';
  try {
    if (typeof window !== 'undefined') {
      raw = (window as any).__SYSTEM_LOCALE__ || '';
    }
    if (!raw && typeof navigator !== 'undefined') {
      raw = navigator.language || '';
    }
  } catch {
    // ignore
  }
  return String(raw).toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

const initialLocale = getSavedLocale() ?? detectSystemLocale();

const i18n = createI18n({
  legacy: false,
  locale: initialLocale,
  fallbackLocale: 'en-US',
  messages: {
    'zh-CN': zhCN,
    'en-US': enUS,
  },
});

// 保持 <html lang> 与当前语言一致（宿主注入的语言可能与之不同）
try {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = initialLocale === 'zh-CN' ? 'zh' : 'en';
  }
} catch {
  // ignore
}

export default i18n;

// 导出供非 Vue 环境使用的翻译函数
export function getT(): (key: string, params?: Record<string, any>) => string {
  return (i18n.global as any).t;
}
