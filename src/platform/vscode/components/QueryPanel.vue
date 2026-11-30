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

    <div class="query-editor">
      <textarea
        ref="queryTextarea"
        v-model="queryText"
        class="query-textarea"
        placeholder="在此输入 SQL 查询语句...&#10;&#10;例如: SELECT * FROM users LIMIT 100"
        @keydown="handleKeydown"
      ></textarea>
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
import { getVSCodeBridge } from '../bridge';
import { toast } from '@/utils/toast';
import { modal } from '@/utils/modal';
import { exportDataToCSV, exportDataToJSON, formatFileName } from '@/platform/database/utils/export';
import { vscodeApiRequest } from '@/platform/vscode/rpc';
import QueryPlanView from '@/platform/database/components/query-plan-view.vue';

const vscode = getVSCodeBridge();
const { t } = useI18n();

const connections = ref<any[]>([]);
const selectedConnectionId = ref('');
const queryText = ref('');
const results = ref<any>(null);
const loading = ref(false);
const exporting = ref(false);
const analyzing = ref(false);
const planResult = ref<any>(null);
const queryTextarea = ref<HTMLTextAreaElement | null>(null);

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
    } else if (message.command === 'selectConnection') {
      selectedConnectionId.value = message.data?.id || '';
    } else if (message.command === 'queryResult') {
      results.value = message.data;
      loading.value = false;
    } else if (message.command === 'error') {
      loading.value = false;
      toast.error(t('vscodeQuery.queryError', { msg: message.data }));
    }
  });
});

onUnmounted(() => disposeMessageListener?.());

function onConnectionChange() {
  // 切换连接后旧结果不再可信，清空以免误读
  results.value = null;
  planResult.value = null;
}

function handleKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    executeQuery();
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    const ta = queryTextarea.value;
    if (ta) {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      queryText.value = queryText.value.substring(0, start) + '  ' + queryText.value.substring(end);
      ta.selectionStart = ta.selectionEnd = start + 2;
    }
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

/** 轻量格式化：关键字大写 + 主要子句换行。不引入 SQL parser，避免改变语句语义。 */
function formatSQL() {
  const keywords = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'ON', 'AND', 'OR'];
  let sql = queryText.value.trim();
  if (!sql) return;
  for (const kw of keywords) {
    sql = sql.replace(new RegExp(`\\b${kw}\\b`, 'gi'), kw);
  }
  // 长短语在前，避免 JOIN 先把 LEFT JOIN 拆开
  for (const kw of ['GROUP BY', 'ORDER BY', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'FROM', 'WHERE', 'HAVING', 'LIMIT', 'OFFSET', 'JOIN']) {
    sql = sql.replace(new RegExp(`\\s+${kw}\\b`, 'g'), `\n${kw}`);
  }
  queryText.value = sql;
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
  if (item.connectionId) selectedConnectionId.value = item.connectionId;
  showHistory.value = false;
  nextTick(() => queryTextarea.value?.focus());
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

.query-textarea {
  flex: 1;
  padding: 12px;
  font-family: var(--dbt-editor-font-family, 'Consolas', 'Monaco', monospace);
  font-size: 13px;
  line-height: 1.6;
  border: none;
  resize: none;
  background-color: var(--dbt-editor-background);
  color: var(--dbt-editor-foreground);
}

.query-textarea:focus {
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
