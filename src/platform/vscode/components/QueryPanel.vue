<template>
  <div class="query-panel">
    <div class="query-toolbar">
      <select v-model="selectedConnectionId" class="query-selector" @change="onConnectionChange">
        <option value="">选择数据库连接</option>
        <option v-for="conn in connections" :key="conn.id" :value="conn.id">
          {{ conn.name }} ({{ conn.type }})
        </option>
      </select>
      <button class="btn btn-primary" @click="executeQuery">执行 (Ctrl+Enter)</button>
      <button class="btn btn-secondary" :disabled="!selectedConnectionId || !queryText.trim() || analyzing" @click="analyzePlan">
        {{ analyzing ? $t('common.processing') : $t('vscodeQuery.analyzePlan') }}
      </button>
      <button class="btn btn-secondary" @click="formatSQL">{{ $t('common.format') }}</button>
      <button class="btn btn-secondary" @click="showHistory = !showHistory">{{ $t('vscodeQuery.historyCount', { n: history.length }) }}</button>
      <button class="btn btn-secondary" @click="clearQuery">清空</button>
      <select v-model="exportFormat" class="export-format" :aria-label="$t('vscodeQuery.exportFormatLabel')" :disabled="!results">
        <option value="csv">CSV</option>
        <option value="json">JSON</option>
      </select>
      <button class="btn btn-secondary" :disabled="!results || exporting" @click="exportResult">
        <span v-if="exporting" class="spinner-border spinner-border-sm me-1" role="status"></span>
        {{ exporting ? $t('common.exporting') : $t('vscodeQuery.exportResult') }}
      </button>
    </div>

    <div v-if="showHistory" class="history-panel">
      <div class="history-head">
        <strong>{{ $t('vscodeQuery.queryHistory') }}</strong>
        <button class="btn btn-secondary btn-sm" :disabled="history.length === 0" @click="clearHistory">{{ $t('vscodeQuery.clearHistory') }}</button>
      </div>
      <div v-if="history.length === 0" class="history-empty">{{ $t('vscodeQuery.noHistory') }}</div>
      <div v-for="item in history" :key="item.id" class="history-item">
        <button class="history-sql" @click="loadFromHistory(item)">
          <span class="history-time">{{ formatTime(item.time) }}</span>
          <code>{{ truncateSql(item.sql) }}</code>
        </button>
        <button class="btn btn-secondary btn-sm" @click="removeHistory(item.id)">{{ $t('common.delete') }}</button>
      </div>
    </div>

    <div class="query-tabs">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="query-tab"
        :class="{ active: tab.id === activeTabId }"
        @click="switchTab(tab.id)"
      >
        <span>{{ tab.title }}</span>
        <button v-if="tabs.length > 1" class="tab-close" @click.stop="closeTab(tab.id)" :title="$t('common.delete')">×</button>
      </div>
      <button class="tab-add" @click="addTab" :title="$t('sqlQueryEditor.newQueryTab')">+</button>
    </div>

    <div class="query-editor">
      <div ref="editorHost" class="query-editor-host"></div>
    </div>

    <div class="query-results">
      <div v-if="loading" class="loading-state">
        <div class="spinner"></div>
        <span>执行中...</span>
      </div>
      <div v-else-if="results" class="results">
        <div class="results-header">
          <div class="results-title">查询结果</div>
          <div class="results-meta">{{ results.rowCount }} 行 · {{ results.executionTime }}ms</div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th v-for="col in results.columns" :key="col">{{ col }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in results.rows" :key="index">
                <td v-for="(cell, ci) in row" :key="ci">{{ formatCell(cell) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-else class="empty-state">
        <div class="empty-icon">📊</div>
        <div class="empty-text">执行查询后，结果将显示在这里</div>
      </div>
    </div>

    <QueryPlanView v-if="planResult" :result="planResult" class="query-plan-embed" @close="planResult = null" />

    <div class="status-bar">
      <div class="status-item">
        <span>{{ selectedConnection?.name || '未选择连接' }}</span>
      </div>
      <div class="status-item" v-if="results?.message">{{ results.message }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue';
import { useI18n } from 'vue-i18n';
import { EditorState } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter, highlightActiveLine,
  drawSelection, placeholder, highlightSpecialChars
} from '@codemirror/view';
import { defaultKeymap, history as cmHistory, historyKeymap, indentWithTab } from '@codemirror/commands';
import { sql as sqlExtension } from '@codemirror/lang-sql';
import { oneDark } from '@codemirror/theme-one-dark';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { getVSCodeBridge } from '../bridge';
import { toast } from '@/utils/toast';
import { modal } from '@/utils/modal';
import { exportDataToCSV, exportDataToJSON, formatFileName } from '@/platform/database/utils/export';
import { clipboardKeymap } from '@/platform/database/utils/cm-clipboard';
import { resolveSqlDialect, formatSqlByParser } from '@/platform/database/utils/sql-format';
import { DatabaseService } from '@/service/database';
import { vscodeApiRequest } from '@/platform/vscode/rpc';
import QueryPlanView from '@/platform/database/components/query-plan-view.vue';

const vscode = getVSCodeBridge();
const { t } = useI18n();

const connections = ref<any[]>([]);
const selectedConnectionId = ref('');
const results = ref<any>(null);
const loading = ref(false);
const exporting = ref(false);
const analyzing = ref(false);
const planResult = ref<any>(null);

interface QueryTab {
  id: string;
  title: string;
  sql: string;
}
let tabSeq = 1;
const tabs = ref<QueryTab[]>([{ id: '1', title: '查询 1', sql: '' }]);
const activeTabId = ref('1');
const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeTabId.value) || tabs.value[0]);
const queryText = computed({
  get: () => activeTab.value?.sql || '',
  set: (value: string) => { if (activeTab.value) activeTab.value.sql = value; }
});

interface QueryHistoryItem {
  id: number;
  time: number;
  connectionId: string;
  connectionName: string;
  sql: string;
}
const history = ref<QueryHistoryItem[]>([]);
const showHistory = ref(false);
const exportFormat = ref<'csv' | 'json'>('csv');

const selectedConnection = computed(() => connections.value.find((c) => c.id === selectedConnectionId.value));
const currentDbType = computed(() => String(selectedConnection.value?.type || ''));

const databaseService = new DatabaseService();
const editorHost = ref<HTMLDivElement | null>(null);
let editorView: EditorView | null = null;
let editorMetaKey = '';
let appliedSchema: Record<string, string[]> | null = null;
const selectedDatabase = ref('');
const sqlSchema = ref<Record<string, string[]>>({});
const schemaCache = new Map<string, Record<string, string[]>>();
const databaseCache = new Map<string, string>();

function loadHistory() {
  const saved = vscode.getState()?.queryHistory;
  if (Array.isArray(saved)) history.value = saved;
}

function saveHistory() {
  // webview state 由宿主持久化：面板隐藏/重载后历史仍在，且无需额外的宿主协议
  vscode.setState({ ...(vscode.getState() || {}), queryHistory: history.value });
}

function pushHistory(sql: string) {
  history.value.unshift({
    id: Date.now() + Math.floor(Math.random() * 1000),
    time: Date.now(),
    connectionId: selectedConnectionId.value,
    connectionName: selectedConnection.value?.name || '',
    sql
  });
  // 只保留最近 50 条，避免 webview state 无限增长
  history.value = history.value.slice(0, 50);
  saveHistory();
}

let disposeMessageListener: (() => void) | undefined;

onMounted(() => {
  vscode.postMessage({ command: 'ready' });
  vscode.postMessage({ command: 'getConnections' });
  loadHistory();
  disposeMessageListener = vscode.onMessage((message: any) => {
    if (message.command === 'connections') {
      connections.value = message.data || [];
      if (selectedConnectionId.value) void loadSchema();
    } else if (message.command === 'selectConnection') {
      selectedConnectionId.value = message.data?.id || '';
      const incomingDb = message.data?.database || message.data?.databaseName || message.data?.dbName || message.data?.db || message.data?.defaultDatabase;
      if (typeof incomingDb === 'string' && incomingDb.trim()) selectedDatabase.value = incomingDb.trim();
      void loadSchema();
    } else if (message.command === 'queryResult') {
      results.value = message.data;
      loading.value = false;
    } else if (message.command === 'error') {
      loading.value = false;
      toast.error(t('vscodeQuery.queryError', { msg: message.data }));
    }
  });
  nextTick(() => {
    initEditor();
    void loadSchema();
  });
});

onUnmounted(() => {
  disposeMessageListener?.();
  editorView?.destroy();
  editorView = null;
});

function onConnectionChange() {
  // 切换连接后旧结果不再可信，清空以免误读
  results.value = null;
  planResult.value = null;
  selectedDatabase.value = '';
  void loadSchema();
}

function getEditorMetaKey() {
  return `${selectedConnectionId.value}::${selectedDatabase.value}::${currentDbType.value}`;
}

function buildEditorExtensions() {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    highlightSpecialChars(),
    cmHistory(),
    drawSelection(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    placeholder('在此输入 SQL 查询语句...\n\n例如: SELECT * FROM users LIMIT 100'),
    sqlExtension({
      dialect: resolveSqlDialect(currentDbType.value),
      schema: sqlSchema.value,
      upperCaseKeywords: true
    }),
    oneDark,
    EditorView.lineWrapping,
    clipboardKeymap,
    keymap.of([
      { key: 'Mod-Enter', preventDefault: true, run: () => { executeQuery(); return true; } },
      indentWithTab,
      ...defaultKeymap,
      ...historyKeymap
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) queryText.value = update.state.doc.toString();
    })
  ];
}

function initEditor() {
  if (!editorHost.value) return;
  editorView?.destroy();
  editorView = new EditorView({
    state: EditorState.create({ doc: queryText.value, extensions: buildEditorExtensions() }),
    parent: editorHost.value
  });
  editorMetaKey = getEditorMetaKey();
  appliedSchema = sqlSchema.value;
}

function rebuildEditor() {
  if (!editorHost.value) return;
  const doc = editorView?.state.doc.toString() ?? queryText.value;
  const anchor = Math.min(editorView?.state.selection.main.anchor ?? doc.length, doc.length);
  const head = Math.min(editorView?.state.selection.main.head ?? doc.length, doc.length);
  editorView?.destroy();
  editorView = new EditorView({
    state: EditorState.create({ doc, extensions: buildEditorExtensions() }),
    parent: editorHost.value
  });
  if (anchor !== head || anchor !== 0) editorView.dispatch({ selection: { anchor, head } });
  editorMetaKey = getEditorMetaKey();
  appliedSchema = sqlSchema.value;
}

function syncEditorFromQuery() {
  if (!editorView) return;
  const doc = queryText.value;
  if (editorView.state.doc.toString() !== doc) {
    editorView.dispatch({ changes: { from: 0, to: editorView.state.doc.length, insert: doc } });
  }
}

function refreshEditorSchema() {
  if (!editorView) return;
  if (editorMetaKey === getEditorMetaKey() && appliedSchema === sqlSchema.value) return;
  rebuildEditor();
}

function resolveDatabaseNameFromConnection(conn: any): string {
  const candidates = [
    selectedDatabase.value,
    conn?.database,
    conn?.databaseName,
    conn?.defaultDatabase,
    conn?.dbName,
    conn?.db,
    conn?.config?.database,
    conn?.config?.databaseName
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

async function resolveSelectedDatabase(connId: string): Promise<string> {
  const current = selectedDatabase.value.trim();
  if (current) return current;
  if (databaseCache.has(connId)) {
    const cached = databaseCache.get(connId) || '';
    selectedDatabase.value = cached;
    return cached;
  }
  const fromConnection = resolveDatabaseNameFromConnection(selectedConnection.value);
  if (fromConnection) {
    selectedDatabase.value = fromConnection;
    databaseCache.set(connId, fromConnection);
    return fromConnection;
  }
  try {
    const response: any = await databaseService.getDatabases(connId);
    if (String(selectedConnectionId.value) !== connId) return '';
    if (response?.ret && response.ret !== 0) return '';
    const data = response?.data ?? response;
    const list = data?.databases ?? data?.list ?? (Array.isArray(data) ? data : []);
    const first = (Array.isArray(list) ? list : []).find((item: any) => {
      const name = typeof item === 'string' ? item : item?.name;
      return typeof name === 'string' && !!name.trim();
    });
    const name = typeof first === 'string' ? first : first?.name;
    if (typeof name === 'string' && name.trim()) {
      selectedDatabase.value = name.trim();
      databaseCache.set(connId, name.trim());
      return selectedDatabase.value;
    }
  } catch (error) {
    console.warn('加载数据库列表失败:', error);
  }
  return '';
}

/** 按当前连接/库拉取表与列用于补全；拿不到库名时退化为仅方言关键字补全。 */
async function loadSchema() {
  const connId = String(selectedConnectionId.value || '');
  if (!connId) {
    selectedDatabase.value = '';
    sqlSchema.value = {};
    refreshEditorSchema();
    return;
  }
  const db = await resolveSelectedDatabase(connId);
  if (String(selectedConnectionId.value) !== connId) return;
  if (!db) {
    sqlSchema.value = {};
    refreshEditorSchema();
    return;
  }
  const key = `${connId}::${db}`;
  if (schemaCache.has(key)) {
    sqlSchema.value = schemaCache.get(key) || {};
    refreshEditorSchema();
    return;
  }
  try {
    const info: any = await databaseService.getDatabaseInfo(connId, db);
    if (String(selectedConnectionId.value) !== connId) return;
    if (info?.ret && info.ret !== 0) throw new Error(info.msg || '获取数据库信息失败');
    const tables = info?.data?.tables ?? info?.tables ?? [];
    const schema: Record<string, string[]> = {};
    for (const item of (Array.isArray(tables) ? tables : []).slice(0, 30)) {
      const name = typeof item === 'string' ? item : item?.name;
      if (typeof name !== 'string' || !name.trim()) continue;
      const table = name.trim();
      try {
        const detail: any = await databaseService.getTableInfo(connId, db, table);
        if (detail?.ret && detail.ret !== 0) throw new Error(detail.msg || '获取表信息失败');
        const columns = detail?.data?.columns ?? detail?.columns ?? [];
        schema[table] = Array.isArray(columns)
          ? columns
              .map((col: any) => (typeof col === 'string' ? col : col?.name))
              .filter((col: any): col is string => typeof col === 'string' && !!col.trim())
          : [];
      } catch {
        schema[table] = [];
      }
    }
    if (String(selectedConnectionId.value) !== connId) return;
    schemaCache.set(key, schema);
    sqlSchema.value = schema;
    refreshEditorSchema();
  } catch (error) {
    console.warn('加载 SQL 补全元数据失败:', error);
  }
}

function addTab() {
  tabSeq += 1;
  const id = String(tabSeq);
  tabs.value.push({ id, title: `查询 ${tabSeq}`, sql: '' });
  activeTabId.value = id;
  nextTick(() => {
    syncEditorFromQuery();
    editorView?.focus();
  });
}

function switchTab(id: string) {
  if (id === activeTabId.value) return;
  activeTabId.value = id;
  nextTick(() => {
    syncEditorFromQuery();
    editorView?.focus();
  });
}

function closeTab(id: string) {
  if (tabs.value.length <= 1) return;
  const index = tabs.value.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  tabs.value.splice(index, 1);
  if (activeTabId.value === id) {
    activeTabId.value = tabs.value[Math.max(0, index - 1)]?.id || tabs.value[0]?.id || '1';
    nextTick(() => syncEditorFromQuery());
  }
}

function executeQuery() {
  if (!selectedConnectionId.value) {
    toast.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  if (!queryText.value.trim()) {
    toast.warning(t('explorer.sqlCannotBeEmpty'));
    return;
  }
  pushHistory(queryText.value.trim());
  planResult.value = null;
  loading.value = true;
  vscode.postMessage({
    command: 'executeQuery',
    // 后端路由只认 id（宿主也会做 connectionId -> id 归一化，这里保持契约一致）
    data: { id: selectedConnectionId.value, sql: queryText.value }
  });
}

/** 走通用 apiRequest 桥接拿归一化执行计划 + 索引建议，复用工作台的树形面板 */
async function analyzePlan() {
  if (!selectedConnectionId.value) {
    toast.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  if (!queryText.value.trim()) {
    toast.warning(t('explorer.sqlCannotBeEmpty'));
    return;
  }
  analyzing.value = true;
  planResult.value = null;
  try {
    const response = await vscodeApiRequest('/api/database/analyzeQueryPlan', {
      id: selectedConnectionId.value,
      sql: queryText.value
    });
    if (response?.ret !== 0) {
      toast.error(response?.msg || t('vscodeQuery.queryError', { msg: '' }));
      return;
    }
    const result = response?.data;
    if (!result?.supported) {
      modal.info(result?.reason || t('monitor.explainUnsupported'));
      return;
    }
    planResult.value = result;
  } catch (error: any) {
    toast.error(error?.message || String(error));
  } finally {
    analyzing.value = false;
  }
}

/** 基于 Lezer 解析树格式化当前活动标签的 SQL，复用桌面端解析器。 */
function formatSQL() {
  const formatted = formatSqlByParser(queryText.value, currentDbType.value);
  if (!formatted) return;
  queryText.value = formatted;
  syncEditorFromQuery();
}

async function exportResult() {
  if (!results.value?.columns?.length) {
    toast.warning(t('vscodeQuery.noExportResult'));
    return;
  }
  exporting.value = true;
  try {
    const data = results.value.rows.map((row: any[]) => {
      const obj: Record<string, any> = {};
      results.value.columns.forEach((col: string, i: number) => {
        obj[col] = row[i];
      });
      return obj;
    });
    const filename = formatFileName('query_result', exportFormat.value);
    if (exportFormat.value === 'json') {
      await exportDataToJSON(data, filename);
    } else {
      await exportDataToCSV(data, {}, filename);
    }
  } finally {
    exporting.value = false;
  }
}

function loadFromHistory(item: QueryHistoryItem) {
  queryText.value = item.sql;
  const previousConnectionId = selectedConnectionId.value;
  if (item.connectionId) selectedConnectionId.value = item.connectionId;
  if (previousConnectionId !== selectedConnectionId.value) selectedDatabase.value = '';
  showHistory.value = false;
  void loadSchema();
  nextTick(() => {
    syncEditorFromQuery();
    editorView?.focus();
  });
}

function removeHistory(id: number) {
  history.value = history.value.filter((h) => h.id !== id);
  saveHistory();
}

async function clearHistory() {
  const confirmed = await modal.confirm(t('vscodeQuery.confirmClearHistory'));
  if (!confirmed) return;
  history.value = [];
  saveHistory();
}

function formatTime(time: number) {
  const d = new Date(time);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

function truncateSql(sql: string) {
  const oneLine = sql.replace(/\s+/g, ' ').trim();
  return oneLine.length > 90 ? oneLine.slice(0, 90) + '…' : oneLine;
}

function clearQuery() {
  queryText.value = '';
  results.value = null;
  planResult.value = null;
  syncEditorFromQuery();
}

function formatCell(cell: any) {
  if (cell === null || cell === undefined) return 'NULL';
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  if (typeof cell === 'object') return JSON.stringify(cell);
  return String(cell);
}
</script>

<style scoped>
.query-panel {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

.query-plan-embed {
  flex: none;
  max-height: 45vh;
  overflow: auto;
  margin: 0 12px 12px;
}

.query-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  background-color: var(--dbt-editorGroupHeader-tabsBackground);
  border-bottom: 1px solid var(--dbt-panel-border);
}

.query-selector {
  min-width: 220px;
  padding: 5px 8px;
  border: 1px solid var(--dbt-input-border);
  background-color: var(--dbt-input-background);
  color: var(--dbt-input-foreground);
  border-radius: 4px;
}

.btn {
  padding: 5px 14px;
  border: none;
  border-radius: 4px;
  font-size: 13px;
  cursor: pointer;
}

.btn-primary {
  background-color: var(--dbt-button-background);
  color: var(--dbt-button-foreground);
}

.btn-primary:hover {
  background-color: var(--dbt-button-hoverBackground);
}

.btn-secondary {
  background-color: var(--dbt-button-secondaryBackground);
  color: var(--dbt-button-secondaryForeground);
}

.btn-secondary:hover {
  background-color: var(--dbt-button-secondaryHoverBackground);
}

.btn-sm {
  padding: 2px 8px;
  font-size: 11px;
}

.export-format {
  padding: 4px 6px;
  border: 1px solid var(--dbt-input-border);
  background: var(--dbt-input-background);
  color: var(--dbt-input-foreground);
  border-radius: 4px;
  font-size: 12px;
}

.history-panel {
  max-height: 200px;
  overflow: auto;
  padding: 8px 12px;
  border-bottom: 1px solid var(--dbt-panel-border);
  background: var(--dbt-editorGroupHeader-tabsBackground);
}

.history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 12px;
}

.history-empty {
  padding: 10px;
  font-size: 12px;
  color: var(--dbt-descriptionForeground);
}

.history-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  border-top: 1px solid var(--dbt-panel-border);
}

.history-sql {
  flex: 1;
  display: flex;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--dbt-foreground);
  text-align: left;
  cursor: pointer;
  font-size: 12px;
}

.history-sql code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-time {
  flex: none;
  color: var(--dbt-descriptionForeground);
}

.query-editor {
  flex: 0 0 40%;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--dbt-panel-border);
  min-height: 120px;
}

.query-tabs {
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 0 12px;
  background-color: var(--dbt-editorGroupHeader-tabsBackground);
  border-bottom: 1px solid var(--dbt-panel-border);
  overflow-x: auto;
}

.query-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 4px 4px 0 0;
  color: var(--dbt-descriptionForeground);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.query-tab.active {
  background-color: var(--dbt-editor-background);
  border-color: var(--dbt-panel-border);
  color: var(--dbt-foreground);
}

.tab-close {
  border: none;
  background: transparent;
  color: inherit;
  padding: 0 0 0 2px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.tab-add {
  border: none;
  background: transparent;
  color: var(--dbt-descriptionForeground);
  padding: 2px 8px;
  font-size: 16px;
  cursor: pointer;
}

.query-editor-host {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background-color: var(--dbt-editor-background);
  color: var(--dbt-editor-foreground);
}

.query-editor-host :deep(.cm-editor) {
  height: 100%;
  background-color: var(--dbt-editor-background);
  color: var(--dbt-editor-foreground);
  font-family: var(--dbt-editor-font-family, 'Consolas', 'Monaco', monospace);
  font-size: 13px;
}

.query-editor-host :deep(.cm-scroller) {
  font-family: inherit;
  line-height: 1.6;
}

.query-editor-host :deep(.cm-gutters) {
  background-color: var(--dbt-editor-background);
  color: var(--dbt-descriptionForeground);
  border-right: 1px solid var(--dbt-panel-border);
}

.query-editor-host :deep(.cm-activeLine),
.query-editor-host :deep(.cm-activeLineGutter) {
  background-color: rgba(128, 128, 128, 0.12);
}

.query-editor-host :deep(.cm-focused) {
  outline: none;
}

.query-results {
  flex: 1;
  overflow: auto;
  padding: 12px;
}

.loading-state,
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 20px;
  text-align: center;
  color: var(--dbt-descriptionForeground);
}

.empty-icon {
  font-size: 48px;
  margin-bottom: 12px;
  opacity: 0.5;
}

.spinner {
  width: 22px;
  height: 22px;
  border: 2px solid var(--dbt-progressBar-background);
  border-top-color: var(--dbt-progressBar-foreground);
  border-radius: 50%;
  animation: spin 0.6s linear infinite;
  margin-bottom: 8px;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.results-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
  padding: 6px 10px;
  background-color: var(--dbt-editorGroupHeader-tabsBackground);
  border-radius: 4px;
}

.results-title {
  font-weight: 600;
}

.results-meta {
  font-size: 12px;
  color: var(--dbt-descriptionForeground);
}

.table-wrap {
  overflow: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.data-table th,
.data-table td {
  padding: 6px 10px;
  text-align: left;
  border-bottom: 1px solid var(--dbt-panel-border);
  white-space: nowrap;
  max-width: 360px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.data-table th {
  background-color: var(--dbt-editorGroupHeader-tabsBackground);
  font-weight: 600;
  position: sticky;
  top: 0;
}

.data-table tbody tr:hover {
  background-color: var(--dbt-list-hoverBackground);
}

.status-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 12px;
  background-color: var(--dbt-statusBar-background);
  color: var(--dbt-statusBar-foreground);
  font-size: 12px;
}

.status-item {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
