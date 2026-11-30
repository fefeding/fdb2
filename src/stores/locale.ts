import { defineStore } from 'pinia';
import i18n, { type AppLocale } from '@/i18n';

const LOCALE_KEY = 'app-locale';

export const useLocaleStore = defineStore('locale', {
  state: () => ({
    // 复用 i18n 的初始语言（已处理「用户手动选择 > 系统语言 > 英文兜底」），
    // 避免切换器挂载时用自己硬编码的默认值把 i18n 检测出的语言覆盖回英文。
    locale: i18n.global.locale.value as AppLocale,
  }),

  getters: {
    isZhCN: (state) => state.locale === 'zh-CN',
    isEnUS: (state) => state.locale === 'en-US',
    localeLabel: (state) => {
      const labels: Record<AppLocale, string> = {
        'zh-CN': '中文',
        'en-US': 'English',
      };
      return labels[state.locale];
    },
  },

  actions: {
    setLocale(locale: AppLocale) {
      this.locale = locale;
      try {
        localStorage.setItem(LOCALE_KEY, locale);
      } catch {
        // ignore
      }
      document.documentElement.lang = locale === 'zh-CN' ? 'zh' : 'en';
    },

    toggleLocale() {
      this.setLocale(this.locale === 'zh-CN' ? 'en-US' : 'zh-CN');
    },
  },
});
