<template>
  <div class="database-layout">
    <!-- 顶部工具栏 -->
    <div class="top-toolbar">
      <div class="toolbar-left">
        <router-link to="/database/index" class="brand-link">
          <div class="brand-icon">
            <i class="bi bi-database-gear"></i>
          </div>
          <span class="brand-name">fdb2</span>
        </router-link>
        <nav class="toolbar-nav" aria-label="database pages">
          <router-link to="/database/dashboard" class="toolbar-nav-link" active-class="active">
            <i class="bi bi-house"></i>
            <span>{{ t('nav.databaseHome') }}</span>
          </router-link>
          <router-link to="/database/sql-query" class="toolbar-nav-link" active-class="active">
            <i class="bi bi-terminal"></i>
            <span>{{ t('nav.sqlQuery') }}</span>
          </router-link>
          <router-link to="/database/query-history" class="toolbar-nav-link" active-class="active">
            <i class="bi bi-clock-history"></i>
            <span>{{ t('queryHistory.title') }}</span>
          </router-link>
          <router-link to="/database/monitor" class="toolbar-nav-link" active-class="active">
            <i class="bi bi-activity"></i>
            <span>{{ t('monitor.title') }}</span>
          </router-link>
          <router-link to="/database/schema-diff" class="toolbar-nav-link" active-class="active">
            <i class="bi bi-git"></i>
            <span>{{ t('schemaDiff.title') }}</span>
          </router-link>
        </nav>
      </div>
      <div class="toolbar-right">
        <span class="app-version" :title="t('app.version')">v{{ appVersion }}</span>
        <button class="about-trigger" @click="aboutStore.open()" :title="t('common.about')">
          <i class="bi bi-info-circle"></i>
          <span class="about-trigger-label">{{ t('common.about') }}</span>
        </button>
        <LanguageSwitcher />
      </div>
    </div>
    <!-- 主要内容区域 -->
    <main class="main-content-modern">
      <div class="content-wrapper">
        <router-view />
      </div>
    </main>

    <!-- 关于工具弹窗 -->
    <transition name="about-fade">
      <div v-if="aboutStore.visible" class="about-modal-overlay" @click.self="aboutStore.close()">
        <div class="about-modal">
          <button class="about-modal-close" @click="aboutStore.close()" :title="t('common.close')">
            <i class="bi bi-x-lg"></i>
          </button>
          <About />
        </div>
      </div>
    </transition>
  </div>
</template>

<script lang="ts" setup>
import { useI18n } from 'vue-i18n';
import LanguageSwitcher from '@/components/language-switcher/index.vue';
import About from './components/about.vue';
import { useAboutStore } from '@/stores/about';

const { t } = useI18n();
const aboutStore = useAboutStore();

// 构建时注入的应用版本号（见 vite.config.ts 的 define）
const appVersion = __APP_VERSION__;
</script>

<style scoped>
/* 顶部工具栏 */
.top-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.375rem 0.75rem;
  background: var(--db-gray-light);
  border-bottom: 1px solid var(--db-border);
  box-shadow: none;
  position: sticky;
  top: 0;
  z-index: 1030;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-width: 0;
}

.toolbar-nav {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  min-width: 0;
  overflow-x: auto;
}

.toolbar-nav-link {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  color: var(--db-text-muted);
  font-size: 0.75rem;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.toolbar-nav-link:hover {
  background: var(--db-bg-soft);
  color: var(--db-dark-color);
}

.toolbar-nav-link.active {
  background: var(--db-primary-bg);
  color: var(--db-primary-color);
}

.brand-link {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  text-decoration: none;
  color: var(--db-dark-color);
  transition: color 0.15s ease;
}

.brand-link:hover {
  color: var(--db-primary-color);
}

.brand-icon {
  width: 24px;
  height: 24px;
  background: var(--db-primary-color);
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 0.8125rem;
}

.brand-name {
  font-size: 0.9375rem;
  font-weight: 600;
  letter-spacing: 0;
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

/* 版本号徽标 */
.app-version {
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1;
  color: var(--db-text-muted);
  background: var(--db-bg-soft);
  border: 1px solid var(--db-border);
  padding: 0.2rem 0.45rem;
  border-radius: 999px;
  letter-spacing: 0.02em;
  cursor: default;
  user-select: none;
}

/* 主布局样式 */
.database-layout {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
}

/* 现代导航栏样式 */
.navbar-modern {
  background: linear-gradient(135deg, var(--db-surface) 0%, var(--db-light-color) 100%);
  border-bottom: 1px solid var(--db-gray-medium);
  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
  padding: 0.75rem 0;
  position: sticky;
  top: 0;
  z-index: 1030;
  backdrop-filter: blur(10px);
}

/* 品牌区域 */
.navbar-brand-wrapper {
  margin-right: 2rem;
}

.navbar-brand-modern {
  display: flex;
  align-items: center;
  gap: 1rem;
  text-decoration: none;
  color: var(--db-dark-color);
  transition: all 0.3s ease;
}

.navbar-brand-modern:hover {
  color: #667eea;
  transform: translateX(2px);
}

/* 旧 navbar 组的品牌图标（当前模板未使用，限定作用域避免覆盖顶部工具栏的 .brand-icon） */
.navbar-brand-modern .brand-icon {
  width: 45px;
  height: 45px;
  background: var(--db-primary-color);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 1.5rem;
  box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
  transition: all 0.3s ease;
}

.navbar-brand-modern .brand-icon:hover {
  transform: rotate(5deg) scale(1.05);
  box-shadow: 0 6px 16px rgba(102, 126, 234, 0.4);
}

.brand-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-name {
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--db-dark-color);
  letter-spacing: -0.025em;
}

.brand-subtitle {
  font-size: 0.75rem;
  color: var(--db-darker-color);
  font-weight: 500;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

/* 移动端切换按钮 */
.navbar-toggler-modern {
  background: none;
  border: none;
  padding: 0.5rem;
  cursor: pointer;
  display: none;
  flex-direction: column;
  gap: 4px;
}

.navbar-toggler-line {
  width: 25px;
  height: 3px;
  background: var(--db-primary-color);
  border-radius: 2px;
  transition: all 0.3s ease;
}

/* 导航折叠区域 */
.navbar-collapse-modern {
  background: transparent;
}

/* 主导航样式 */
.navbar-nav-modern {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.nav-item-modern {
  position: relative;
}

.nav-link-modern {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 1.25rem;
  border-radius: 12px;
  color: var(--db-darker-color);
  text-decoration: none;
  font-weight: 500;
  transition: all 0.3s ease;
  position: relative;
  overflow: hidden;
}

.nav-link-modern:hover {
  background: rgba(102, 126, 234, 0.1);
  color: #667eea;
  transform: translateY(-1px);
}

.nav-link-modern.active {
  background: var(--db-primary-color);
  color: var(--db-on-accent);
  box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
}

.nav-icon {
  font-size: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
}

.nav-text {
  font-size: 0.95rem;
  font-weight: 600;
  letter-spacing: 0.025em;
}

.nav-indicator {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 4px;
  height: 4px;
  background: var(--db-surface);
  border-radius: 50%;
  opacity: 0;
  transition: all 0.3s ease;
}

.nav-link-modern.active .nav-indicator {
  opacity: 1;
}

/* 用户菜单样式 */
.nav-icon-only {
  padding: 0.75rem;
  min-width: auto;
}

.notification-dot {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 8px;
  height: 8px;
  background: var(--db-danger-color);
  border-radius: 50%;
  border: 2px solid var(--db-surface);
  animation: pulse 2s ease-in-out infinite;
}

.user-menu-toggle {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem;
  border-radius: 12px;
  transition: all 0.3s ease;
}

.user-menu-toggle:hover {
  background: rgba(102, 126, 234, 0.1);
}

.user-avatar {
  width: 40px;
  height: 40px;
  background: var(--db-primary-color);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 1.25rem;
  box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
}

.user-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.user-name {
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--db-dark-color);
}

.user-role {
  font-size: 0.75rem;
  color: var(--db-darker-color);
  font-weight: 500;
}

.dropdown-arrow {
  color: var(--db-gray-dark);
  font-size: 0.75rem;
  transition: all 0.3s ease;
}

.user-menu-toggle:hover .dropdown-arrow {
  color: #667eea;
  transform: translateY(1px);
}

/* 现代下拉菜单样式 */
.dropdown-menu-modern {
  background: var(--db-surface);
  border: 1px solid var(--db-gray-medium);
  border-radius: 16px;
  box-shadow: 0 10px 25px rgba(0, 0, 0, 0.1), 0 4px 10px rgba(0, 0, 0, 0.05);
  padding: 0.75rem;
  min-width: 280px;
  backdrop-filter: blur(10px);
  margin-top: 0.75rem;
}

.dropdown-header {
  padding: 0.5rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--db-gray-dark);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  border-bottom: 1px solid var(--db-gray-light);
  margin-bottom: 0.5rem;
}

.dropdown-item-modern {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem;
  border-radius: 8px;
  color: var(--db-text-body);
  text-decoration: none;
  transition: all 0.2s ease;
  margin-bottom: 2px;
}

.dropdown-item-modern:hover {
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-gray-light) 100%);
  color: #667eea;
  transform: translateX(4px);
}

.dropdown-item-modern.text-danger:hover {
  background: linear-gradient(135deg, var(--db-danger-bg) 0%, var(--db-danger-bg) 100%);
  color: #dc2626;
}

.dropdown-item-content {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dropdown-item-title {
  font-size: 0.9rem;
  font-weight: 600;
  color: inherit;
}

.dropdown-item-desc {
  font-size: 0.75rem;
  color: var(--db-gray-dark);
}

.dropdown-divider-modern {
  margin: 0.75rem -0.75rem;
  border: none;
  border-top: 1px solid var(--db-border);
}

/* 主要内容区域 */
.main-content-modern {
  flex: 1;
  display: flex;
  flex-direction: column;
  background: transparent;
  overflow: hidden;
}

.content-wrapper {
  flex: 1;
  background: var(--db-surface);
  overflow-y: auto;
  height: 100%;
}



/* 动画效果 */
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.6; transform: scale(1.2); }
}

/* 响应式设计 */
@media (max-width: 768px) {
  .content-wrapper {
    padding: 0.5rem;
  }
}

@media (max-width: 480px) {
  .content-wrapper {
    padding: 0.25rem;
  }

  .toolbar-nav-link span {
    display: none;
  }
}

/* 关于工具触发按钮 */
.about-trigger {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
  color: var(--db-text-muted);
  font-size: 0.75rem;
  font-weight: 500;
  transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
  user-select: none;
  border: 1px solid var(--db-border);
  background: transparent;
}

.about-trigger:hover {
  background: var(--db-bg-soft);
  color: var(--db-dark-color);
  border-color: var(--db-border-light);
}

/* 关于工具弹窗 */
.about-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2000;
  padding: 1.5rem;
}

.about-modal {
  position: relative;
  width: 100%;
  max-width: 860px;
  max-height: 90vh;
  overflow-y: auto;
  background: var(--db-bg-soft2);
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  box-shadow: var(--db-shadow-2xl);
}

.about-modal-close {
  position: absolute;
  top: 0.75rem;
  right: 0.75rem;
  z-index: 2;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--db-border);
  border-radius: 4px;
  background: transparent;
  color: var(--db-text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.about-modal-close:hover {
  background: var(--db-bg-soft);
  color: var(--db-dark-color);
  border-color: var(--db-border-light);
}

.about-fade-enter-active,
.about-fade-leave-active {
  transition: opacity 0.25s ease;
}

.about-fade-enter-from,
.about-fade-leave-to {
  opacity: 0;
}
</style>