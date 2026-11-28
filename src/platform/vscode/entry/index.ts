/**
 * VSCode WebView 统一入口。
 * 宿主在 HTML 中注入 window.__PANEL_TYPE__，据此挂载对应的 Vue 面板组件。
 */
import { createApp } from 'vue';
import ConnectionPanel from '../components/ConnectionPanel.vue';
import QueryPanel from '../components/QueryPanel.vue';
import DatabasePanel from '../components/DatabasePanel.vue';
import TableDataPanel from '../components/TableDataPanel.vue';
import TableStructurePanel from '../components/TableStructurePanel.vue';
import { mountExplorer } from './explorer';
import { installVscodeShellStyle } from '../theme';
import { installClipboardPolyfill } from '../clipboard';
import toastPlugin from '@/components/toast/index';
import modalPlugin from '@/components/modal/index';
import i18n from '@/i18n';
// 复用的桌面端 DataEditor / TableEditor / Modal 使用 Bootstrap 类名，
// 独立面板同样需要加载样式（与 explorer 入口共用同一份 CSS，不会重复打包）。
import 'bootstrap/dist/css/bootstrap.css';
import 'bootstrap-icons/font/bootstrap-icons.css';
import '../style.css';

// 必须在挂载前注入，避免首帧闪烁
installVscodeShellStyle();
// webview 内 navigator.clipboard 受限，提前兜底，保证复制/剪切可用
installClipboardPolyfill();

const type = (window as any).__PANEL_TYPE__ || 'database';

const registry: Record<string, any> = {
  connection: ConnectionPanel,
  query: QueryPanel,
  database: DatabasePanel,
  tableData: TableDataPanel,
  tableStructure: TableStructurePanel
};

if (type === 'explorer') {
  // 完整工作台：复用桌面端视图（toast/modal 插件在 mountExplorer 内安装）
  mountExplorer();
} else {
  const component = registry[type] || DatabasePanel;
  const app = createApp(component);
  app.use(i18n);
  app.use(toastPlugin);
  app.use(modalPlugin);
  app.mount('#app');
}
