<template>
  <div class="sql-query-editor">
    <div class="query-header">
      <div class="query-title">
        <i class="bi bi-terminal"></i>
        <span>SQL查询编辑器</span>
      </div>
      <div class="query-controls">
        <select v-model="selectedConnection" class="connection-select" @change="loadDatabases">
          <option value="">选择数据库连接</option>
          <option v-for="connection in connections" :key="connection.id" :value="connection.id">
            {{ connection.name }}
          </option>
        </select>
        <select v-model="selectedDatabase" class="connection-select database-select">
          <option value="">{{ $t('sqlQueryEditor.defaultDatabase') }}</option>
          <option v-for="database in databases" :key="database" :value="database">
            {{ database }}
          </option>
        </select>
        <button class="btn-run" @click="executeQuery" :disabled="!querySql || !selectedConnection || isExecuting">
          <i class="bi bi-play-fill"></i>
          <span>执行</span>
        </button>
        <button class="btn-format" @click="formatSql" :disabled="!querySql">
          <i class="bi bi-code-slash"></i>
          <span>格式化</span>
        </button>
        <button class="btn-clear" @click="clearQuery">
          <i class="bi bi-trash"></i>
          <span>清空</span>
        </button>
        <button class="btn-save" @click="saveQuery" :disabled="!querySql">
          <i class="bi bi-save"></i>
          <span>保存</span>
        </button>
      </div>
    </div>

    <div class="saved-queries" v-if="savedQueries.length > 0">
      <span class="saved-queries-label">{{ $t('sqlQueryEditor.savedQueries') }}</span>
      <button
        v-for="item in savedQueries"
        :key="item.id"
        class="saved-query-chip"
        :title="item.description || item.sql"
        @click="loadSavedQuery(item)"
      >
        <i class="bi bi-file-code"></i>
        <span>{{ item.name }}</span>
      </button>
    </div>

    <div class="query-editor-wrapper">
      <div class="editor-toolbar">
        <div class="toolbar-left">
          <button 
            v-for="snippet in sqlSnippets" 
            :key="snippet.name"
            class="snippet-btn"
            @click="insertSnippet(snippet)"
            :title="snippet.description"
          >
            <i :class="snippet.icon"></i>
            <span>{{ snippet.name }}</span>
          </button>
        </div>
        <div class="toolbar-right">
          <span class="line-info">行: {{ currentLine }}, 列: {{ currentColumn }}</span>
          <span class="sql-mode">{{ getSqlModeLabel() }}</span>
        </div>
      </div>
      
      <div class="editor-container">
        <textarea
          ref="sqlEditor"
          v-model="querySql"
          class="sql-editor"
          placeholder="在此输入SQL查询语句..."
          @input="handleInput"
          @keydown="handleKeydown"
          @scroll="syncScroll"
          spellcheck="false"
        ></textarea>
        <div class="line-numbers" ref="lineNumbers" @scroll="syncScroll">
          <div 
            v-for="line in lineCount" 
            :key="line"
            class="line-number"
            :class="{ 'current-line': line === currentLine }"
          >
            {{ line }}
          </div>
        </div>
      </div>
    </div>

    <div class="query-results" v-if="resultColumns.length > 0 || queryResults.length > 0 || queryError">
      <div class="results-header">
        <div class="results-info">
          <i class="bi bi-table"></i>
          <span>查询结果</span>
          <span class="results-count" v-if="resultColumns.length > 0 || queryResults.length > 0">
            ({{ queryResults.length }} 行)
          </span>
        </div>
        <div class="results-actions">
          <button class="btn-export" @click="exportResults" v-if="queryResults.length > 0" :disabled="exporting">
            <span v-if="exporting" class="spinner-border spinner-border-sm" role="status"></span>
            <i v-else class="bi bi-download"></i>
            <span>{{ exporting ? $t('common.exporting') : '导出' }}</span>
          </button>
          <button class="btn-clear-results" @click="clearResults">
            <i class="bi bi-x-lg"></i>
            <span>清除</span>
          </button>
        </div>
      </div>

      <div class="results-content">
        <div class="error-message" v-if="queryError">
          <i class="bi bi-exclamation-triangle"></i>
          <div>
            <strong>查询错误:</strong>
            <p>{{ queryError }}</p>
          </div>
        </div>
        
        <div class="results-table-wrapper" v-else>
          <table class="results-table">
            <thead>
              <tr>
                <th v-for="column in columns" :key="column" @click="sortByColumn(column)">
                  {{ column }}
                  <i class="bi bi-arrow-down-up" v-if="sortColumn === column"></i>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in paginatedResults" :key="index">
                <td v-for="column in columns" :key="column" :title="formatCellValue(row[column])">
                  {{ formatCellValue(row[column]) }}
                </td>
              </tr>
              <tr v-if="paginatedResults.length === 0">
                <td :colspan="columns.length || 1" class="no-results">{{ $t('common.noData') }}</td>
              </tr>
            </tbody>
          </table>
          
          <div class="pagination" v-if="totalPages > 1">
            <button @click="prevPage" :disabled="currentPage === 1">
              <i class="bi bi-chevron-left"></i>
            </button>
            <span class="page-info">{{ currentPage }} / {{ totalPages }}</span>
            <button @click="nextPage" :disabled="currentPage === totalPages">
              <i class="bi bi-chevron-right"></i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 保存查询对话框 -->
    <div class="modal-overlay" v-if="showSaveDialog">
      <div class="modal-content">
        <div class="modal-header">
          <h3>保存SQL查询</h3>
          <button class="modal-close" @click="closeSaveDialog">
            <i class="bi bi-x-lg"></i>
          </button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label>查询名称</label>
            <input v-model="queryName" type="text" placeholder="输入查询名称" class="form-input">
          </div>
          <div class="form-group">
            <label>描述</label>
            <textarea v-model="queryDescription" placeholder="输入查询描述" class="form-textarea" rows="3"></textarea>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn-cancel" @click="closeSaveDialog">取消</button>
          <button class="btn-confirm" @click="confirmSave" :disabled="!queryName">保存</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, nextTick, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ConnectionService, DatabaseService } from '@/service/database';
import type { ConnectionEntity } from '@/typings/database';
import { getVSCodeBridge, isVSCodeEnvironment } from '@/platform/vscode/bridge';
import { exportDataToCSV } from '../utils/export';

const connectionService = new ConnectionService();
const databaseService = new DatabaseService();
const route = useRoute();
const { t } = useI18n();

const SAVED_QUERIES_KEY = 'fdb2.savedQueries';
const QUERY_HISTORY_KEY = 'fdb2.queryHistory';

interface SavedQuery {
  id: string;
  name: string;
  description: string;
  sql: string;
  connectionId: string;
  database: string;
  createdAt: string;
}

// 响应式数据
const querySql = ref('');
const selectedConnection = ref('');
const selectedDatabase = ref('');
const connections = ref<ConnectionEntity[]>([]);
const databases = ref<string[]>([]);
const queryResults = ref<any[]>([]);
const exporting = ref(false);
const resultColumns = ref<string[]>([]);
const savedQueries = ref<SavedQuery[]>([]);
const isExecuting = ref(false);
const queryError = ref('');
const currentLine = ref(1);
const currentColumn = ref(1);
const showSaveDialog = ref(false);
const queryName = ref('');
const queryDescription = ref('');

// 分页相关
const currentPage = ref(1);
const pageSize = ref(50);

// 排序相关
const sortColumn = ref('');
const sortDirection = ref<'asc' | 'desc'>('asc');

// SQL代码片段
const sqlSnippets = ref([
  { name: 'SELECT', icon: 'bi-cursor-text', description: 'SELECT语句模板', template: 'SELECT * FROM table_name WHERE condition;' },
  { name: 'INSERT', icon: 'bi-plus-square', description: 'INSERT语句模板', template: 'INSERT INTO table_name (column1, column2) VALUES (value1, value2);' },
  { name: 'UPDATE', icon: 'bi-pencil-square', description: 'UPDATE语句模板', template: 'UPDATE table_name SET column1 = value1 WHERE condition;' },
  { name: 'DELETE', icon: 'bi-trash', description: 'DELETE语句模板', template: 'DELETE FROM table_name WHERE condition;' },
  { name: 'JOIN', icon: 'bi-link-45deg', description: 'JOIN语句模板', template: 'SELECT a.*, b.* FROM table_a a JOIN table_b b ON a.id = b.id;' },
  { name: 'FUNCTION', icon: 'bi-gear', description: '函数模板', template: 'SELECT COUNT(*), AVG(column), MAX(column), MIN(column) FROM table_name;' }
]);

// 计算属性
const lineCount = computed(() => {
  return querySql.value.split('\n').length;
});

const columns = computed(() => {
  if (resultColumns.value.length > 0) return resultColumns.value;
  if (queryResults.value.length === 0) return [];
  return Object.keys(queryResults.value[0]);
});

const sortedResults = computed(() => {
  if (!sortColumn.value) return queryResults.value;
  
  return [...queryResults.value].sort((a, b) => {
    const aVal = a[sortColumn.value];
    const bVal = b[sortColumn.value];
    
    if (aVal === null || aVal === undefined) return 1;
    if (bVal === null || bVal === undefined) return -1;
    
    let comparison = 0;
    if (typeof aVal === 'number' && typeof bVal === 'number') {
      comparison = aVal - bVal;
    } else {
      comparison = String(aVal).localeCompare(String(bVal));
    }
    
    return sortDirection.value === 'asc' ? comparison : -comparison;
  });
});

const totalPages = computed(() => {
  return Math.ceil(sortedResults.value.length / pageSize.value);
});

const paginatedResults = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  const end = start + pageSize.value;
  return sortedResults.value.slice(start, end);
});

// 引用
const sqlEditor = ref<HTMLTextAreaElement>();
const lineNumbers = ref<HTMLDivElement>();

// 持久化：桌面端用 localStorage，VSCode webview 用宿主 state
function readPersisted(key: string, stateKey: string): any[] {
  if (isVSCodeEnvironment()) {
    const state = getVSCodeBridge().getState() || {};
    return Array.isArray(state[stateKey]) ? state[stateKey] : [];
  }
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.warn('读取本地数据失败:', e);
    return [];
  }
}

function writePersisted(key: string, stateKey: string, value: any[]) {
  if (isVSCodeEnvironment()) {
    const bridge = getVSCodeBridge();
    bridge.setState({ ...(bridge.getState() || {}), [stateKey]: value });
    return;
  }
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('保存本地数据失败:', e);
  }
}

function getSqlType(sql: string): string {
  const match = sql.trim().match(/^[A-Za-z]+/);
  return match ? match[0].toUpperCase() : 'SQL';
}

function appendQueryHistory(record: Record<string, any>) {
  const history = readPersisted(QUERY_HISTORY_KEY, 'queryHistory');
  history.unshift(record);
  writePersisted(QUERY_HISTORY_KEY, 'queryHistory', history.slice(0, 100));
}

function loadSavedQueries() {
  savedQueries.value = readPersisted(SAVED_QUERIES_KEY, 'savedQueries')
    .filter((item: any) => item && typeof item.sql === 'string')
    .map((item: any) => ({
      id: String(item.id || `${Date.now()}-${Math.random()}`),
      name: String(item.name || t('sqlQueryEditor.unnamedQuery')),
      description: String(item.description || ''),
      sql: item.sql,
      connectionId: String(item.connectionId || ''),
      database: String(item.database || ''),
      createdAt: String(item.createdAt || '')
    }));
}

// 方法
async function loadConnections() {
  try {
    const response = await connectionService.getAllConnections();
    connections.value = (response as any)?.data || [];
  } catch (error) {
    console.error('加载连接列表失败:', error);
  }
}

async function loadDatabases() {
  databases.value = [];
  selectedDatabase.value = '';
  if (!selectedConnection.value) return;
  try {
    const response = await databaseService.getDatabases(String(selectedConnection.value));
    const data = (response as any)?.data ?? response;
    const list = data?.databases ?? (Array.isArray(data) ? data : []);
    databases.value = Array.isArray(list)
      ? list.map((db: any) => (typeof db === 'string' ? db : db?.name)).filter(Boolean)
      : [];
  } catch (error) {
    console.error('加载数据库列表失败:', error);
  }
}

function handleInput() {
  updateCursorInfo();
  updateLineNumbers();
}

function handleKeydown(event: KeyboardEvent) {
  // Tab键插入缩进
  if (event.key === 'Tab') {
    event.preventDefault();
    const textarea = sqlEditor.value;
    if (!textarea) return;
    
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = querySql.value;
    
    // 插入2个空格作为缩进
    const newText = text.substring(0, start) + '  ' + text.substring(end);
    querySql.value = newText;
    
    // 设置光标位置
    nextTick(() => {
      textarea.selectionStart = textarea.selectionEnd = start + 2;
      updateCursorInfo();
    });
  }
  
  // Ctrl+Enter 执行查询
  if (event.ctrlKey && event.key === 'Enter') {
    executeQuery();
  }
}

function updateCursorInfo() {
  const textarea = sqlEditor.value;
  if (!textarea) return;
  
  const text = textarea.value;
  const position = textarea.selectionStart;
  
  const textBeforeCursor = text.substring(0, position);
  const lines = textBeforeCursor.split('\n');
  
  currentLine.value = lines.length;
  currentColumn.value = (lines[lines.length - 1] || '').length + 1;
}

function updateLineNumbers() {
  // 行号由模板自动更新
}

function syncScroll() {
  if (sqlEditor.value && lineNumbers.value) {
    lineNumbers.value.scrollTop = sqlEditor.value.scrollTop;
  }
}

function insertSnippet(snippet: any) {
  const textarea = sqlEditor.value;
  if (!textarea) return;
  
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const text = querySql.value;
  
  const newText = text.substring(0, start) + snippet.template + text.substring(end);
  querySql.value = newText;
  
  nextTick(() => {
    textarea.focus();
    updateCursorInfo();
  });
}

async function executeQuery() {
  if (!querySql.value.trim() || !selectedConnection.value || isExecuting.value) {
    return;
  }

  const sql = querySql.value.trim();
  const connectionId = String(selectedConnection.value);
  const database = String(selectedDatabase.value || '') || undefined;
  const connectionName = connections.value.find((c) => String(c.id) === connectionId)?.name || '';
  const start = Date.now();

  queryError.value = '';
  queryResults.value = [];
  resultColumns.value = [];
  currentPage.value = 1;
  isExecuting.value = true;

  try {
    const response = await databaseService.executeQuery(connectionId, sql, database);
    const envelope = (response as any)?.data ?? response;
    const result = envelope?.columns ? envelope : (envelope?.data ?? envelope);
    const rawColumns: any[] = Array.isArray(result?.columns) ? result.columns : [];
    const rawRows: any[] = Array.isArray(result?.rows)
      ? result.rows
      : (Array.isArray(result) ? result : []);

    const rows = rawRows.map((row: any) => {
      if (!Array.isArray(row)) return row;
      return rawColumns.reduce((obj: Record<string, any>, column: any, index: number) => {
        obj[String(column)] = row[index];
        return obj;
      }, {});
    });

    resultColumns.value = rawColumns.map(String);
    queryResults.value = rows;
    if (resultColumns.value.length === 0 && rows.length > 0) {
      resultColumns.value = Object.keys(rows[0] || {});
    }

    appendQueryHistory({
      id: String(Date.now()),
      type: getSqlType(sql),
      sql,
      timestamp: new Date().toISOString(),
      executionTime: Date.now() - start,
      status: 'success',
      connectionId,
      connectionName,
      isFavorite: false,
      affectedRows: 0,
      returnedRows: rows.length,
      resultPreview: {
        columns: resultColumns.value,
        data: rows.slice(0, 5)
      }
    });
  } catch (error: any) {
    queryError.value = error?.msg || error?.message || t('explorer.sqlExecuteFailed');
    appendQueryHistory({
      id: String(Date.now()),
      type: getSqlType(sql),
      sql,
      timestamp: new Date().toISOString(),
      executionTime: Date.now() - start,
      status: 'failed',
      connectionId,
      connectionName,
      isFavorite: false,
      errorMessage: queryError.value
    });
  } finally {
    isExecuting.value = false;
  }
}

function formatSql() {
  // 简单的SQL格式化
  let formatted = querySql.value
    .replace(/\s+/g, ' ')
    .replace(/,/g, ',\n    ')
    .replace(/\bFROM\b/gi, '\nFROM')
    .replace(/\bWHERE\b/gi, '\nWHERE')
    .replace(/\bORDER BY\b/gi, '\nORDER BY')
    .replace(/\bGROUP BY\b/gi, '\nGROUP BY')
    .replace(/\bHAVING\b/gi, '\nHAVING')
    .replace(/\bLIMIT\b/gi, '\nLIMIT')
    .trim();
  
  querySql.value = formatted;
}

function clearQuery() {
  querySql.value = '';
  queryError.value = '';
  queryResults.value = [];
  currentPage.value = 1;
}

function clearResults() {
  queryResults.value = [];
  resultColumns.value = [];
  queryError.value = '';
}

function sortByColumn(column: string) {
  if (sortColumn.value === column) {
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortColumn.value = column;
    sortDirection.value = 'asc';
  }
}

async function exportResults() {
  if (queryResults.value.length === 0) return;
  exporting.value = true;
  try {
    // 生成表头映射
    const headers: Record<string, string> = {};
    columns.value.forEach(col => {
      headers[col] = col;
    });

    // 使用导出工具（静态导入，兼容 VSCode IIFE webview 构建）
    await exportDataToCSV(queryResults.value, headers, `query_results_${new Date().getTime()}.csv`);
  } finally {
    exporting.value = false;
  }
}

function formatCellValue(value: any): string {
  if (value === null || value === undefined) return '';
  
  // 尝试检测并格式化 JSON 数据
  let strValue = String(value);
  if (typeof value === 'string') {
    // 检查是否可能是 JSON 字符串
    const trimmedValue = strValue.trim();
    if ((trimmedValue.startsWith('{') && trimmedValue.endsWith('}')) || 
        (trimmedValue.startsWith('[') && trimmedValue.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmedValue);
        // 格式化 JSON 并限制长度
        const formatted = JSON.stringify(parsed, null, 2);
        if (formatted.length > 50) {
          return formatted.substring(0, 50) + '...';
        }
        return formatted;
      } catch (e) {
        // 不是有效的 JSON，继续处理
      }
    }
  } else if (typeof value === 'object') {
    // 对于对象或数组类型，直接格式化
    try {
      const formatted = JSON.stringify(value, null, 2);
      if (formatted.length > 50) {
        return formatted.substring(0, 50) + '...';
      }
      return formatted;
    } catch (e) {
      // 格式化失败，继续处理
    }
  }
  
  // 对于普通字符串，限制显示长度
  if (strValue.length > 50) return strValue.substring(0, 50) + '...';
  
  return strValue;
}

function getSqlModeLabel(): string {
  const sql = querySql.value.toUpperCase().trim();
  if (sql.startsWith('SELECT')) return 'SELECT';
  if (sql.startsWith('INSERT')) return 'INSERT';
  if (sql.startsWith('UPDATE')) return 'UPDATE';
  if (sql.startsWith('DELETE')) return 'DELETE';
  if (sql.startsWith('CREATE')) return 'CREATE';
  if (sql.startsWith('DROP')) return 'DROP';
  if (sql.startsWith('ALTER')) return 'ALTER';
  return 'SQL';
}

function saveQuery() {
  showSaveDialog.value = true;
}

function closeSaveDialog() {
  showSaveDialog.value = false;
  queryName.value = '';
  queryDescription.value = '';
}

function confirmSave() {
  if (!queryName.value.trim()) return;
  const record: SavedQuery = {
    id: String(Date.now()),
    name: queryName.value.trim(),
    description: queryDescription.value.trim(),
    sql: querySql.value,
    connectionId: String(selectedConnection.value || ''),
    database: String(selectedDatabase.value || ''),
    createdAt: new Date().toISOString()
  };
  const existing = readPersisted(SAVED_QUERIES_KEY, 'savedQueries');
  const next = [record, ...existing.filter((item: any) => item?.name !== record.name)];
  writePersisted(SAVED_QUERIES_KEY, 'savedQueries', next.slice(0, 50));
  loadSavedQueries();
  closeSaveDialog();
}

async function loadSavedQuery(item: SavedQuery) {
  querySql.value = item.sql;
  if (item.connectionId) {
    selectedConnection.value = item.connectionId;
    await loadDatabases();
  }
  if (item.database) selectedDatabase.value = item.database;
  queryError.value = '';
  nextTick(() => {
    updateCursorInfo();
    sqlEditor.value?.focus();
  });
}

function nextPage() {
  if (currentPage.value < totalPages.value) {
    currentPage.value++;
  }
}

function prevPage() {
  if (currentPage.value > 1) {
    currentPage.value--;
  }
}

// 生命周期
onMounted(async () => {
  await loadConnections();
  loadSavedQueries();

  // 支持从查询历史「重新执行」跳转过来时带入 SQL / 连接 / 数据库
  const sql = route.query.sql;
  if (typeof sql === 'string' && sql) querySql.value = sql;
  const connectionId = route.query.connectionId;
  if (typeof connectionId === 'string' && connectionId) {
    selectedConnection.value = connectionId;
    await loadDatabases();
  }
  const database = route.query.database;
  if (typeof database === 'string' && database) selectedDatabase.value = database;

  nextTick(() => updateCursorInfo());
});

// 监听查询文本变化
watch(querySql, () => {
  nextTick(() => {
    updateCursorInfo();
  });
});
</script>

<style scoped>
.sql-query-editor {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--db-surface);
  border-radius: 12px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  overflow: hidden;
}

.query-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem 1.5rem;
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-border) 100%);
  border-bottom: 1px solid var(--db-border);
}

.query-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 600;
  color: var(--db-dark-color);
  font-size: 1.1rem;
}

.query-controls {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.connection-select {
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  min-width: 200px;
  font-size: 0.875rem;
}

.query-controls button {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.query-controls button:hover:not(:disabled) {
  background: var(--db-bg-soft);
  transform: translateY(-1px);
}

.query-controls button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-run {
  background: var(--db-accent-color) !important;
  color: var(--db-on-accent) !important;
  border: none !important;
}

.btn-run:hover:not(:disabled) {
  background: #059669 !important;
}

.btn-format {
  background: var(--db-info-color) !important;
  color: var(--db-on-accent) !important;
  border: none !important;
}

.btn-save {
  background: #8b5cf6 !important;
  color: var(--db-on-accent) !important;
  border: none !important;
}

.database-select {
  min-width: 140px;
}

.saved-queries {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1.5rem;
  background: var(--db-bg-soft3);
  border-bottom: 1px solid var(--db-border);
  overflow-x: auto;
}

.saved-queries-label {
  font-size: 0.75rem;
  color: var(--db-text-muted);
  white-space: nowrap;
}

.saved-query-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--db-border-light);
  border-radius: 999px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.75rem;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.2s ease;
}

.saved-query-chip:hover {
  color: #667eea;
  border-color: #667eea;
}

.no-results {
  text-align: center;
  color: var(--db-text-muted);
  padding: 1.5rem !important;
}

.query-editor-wrapper {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 300px;
}

.editor-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.5rem 1rem;
  background: var(--db-light-color);
  border-bottom: 1px solid var(--db-border-gray);
  font-size: 0.875rem;
}

.toolbar-left {
  display: flex;
  gap: 0.25rem;
}

.snippet-btn {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem 0.5rem;
  background: var(--db-surface);
  border: 1px solid var(--db-border-light);
  border-radius: 6px;
  font-size: 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.snippet-btn:hover {
  background: #667eea;
  color: var(--db-on-accent);
  border-color: #667eea;
}

.toolbar-right {
  display: flex;
  gap: 1rem;
  align-items: center;
  color: var(--db-text-muted);
}

.sql-mode {
  background: #667eea;
  color: var(--db-on-accent);
  padding: 0.125rem 0.5rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 500;
}

.editor-container {
  flex: 1;
  display: flex;
  position: relative;
  overflow: hidden;
}

.sql-editor {
  flex: 1;
  padding: 1rem;
  padding-left: 4rem;
  border: none;
  outline: none;
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  font-size: 14px;
  line-height: 1.5;
  resize: none;
  background: var(--db-bg-soft4);
  color: var(--db-dark-color);
  tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
  overflow-x: auto;
}

.line-numbers {
  position: absolute;
  left: 0;
  top: 0;
  width: 3rem;
  padding: 1rem 0.5rem;
  background: var(--db-gray-light);
  border-right: 1px solid var(--db-border);
  font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
  font-size: 14px;
  line-height: 1.5;
  text-align: right;
  color: var(--db-text-muted);
  overflow: hidden;
  pointer-events: none;
}

.line-number {
  height: 21px;
  display: flex;
  justify-content: flex-end;
  align-items: center;
}

.current-line {
  background: rgba(102, 126, 234, 0.1);
  color: #667eea;
  font-weight: 600;
}

.query-results {
  background: var(--db-surface);
  border-top: 1px solid var(--db-border);
  max-height: 400px;
  display: flex;
  flex-direction: column;
}

.results-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem 1.5rem;
  background: var(--db-light-color);
  border-bottom: 1px solid var(--db-border);
}

.results-info {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 600;
  color: var(--db-dark-color);
}

.results-count {
  color: var(--db-text-muted);
  font-weight: 400;
}

.results-actions {
  display: flex;
  gap: 0.5rem;
}

.results-actions button {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.results-actions button:hover {
  background: var(--db-bg-soft);
}

.btn-export {
  background: var(--db-accent-color) !important;
  color: var(--db-on-accent) !important;
  border: none !important;
}

.results-content {
  flex: 1;
  overflow: hidden;
}

.error-message {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 1rem 1.5rem;
  background: var(--db-danger-bg);
  border-left: 4px solid #ef4444;
  color: var(--db-danger-fg);
}

.error-message i {
  color: #ef4444;
  font-size: 1.25rem;
  margin-top: 0.125rem;
}

.error-message p {
  margin: 0.5rem 0 0 0;
  font-family: monospace;
  background: var(--db-danger-bg);
  padding: 0.5rem;
  border-radius: 4px;
}

.results-table-wrapper {
  height: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.results-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.875rem;
}

.results-table th {
  background: var(--db-light-color);
  padding: 0.75rem;
  text-align: left;
  font-weight: 600;
  color: var(--db-text-body);
  border-bottom: 2px solid var(--db-border-gray);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.results-table th:hover {
  background: var(--db-gray-light);
}

.results-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--db-bg-soft);
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.results-table tr:hover {
  background: var(--db-bg-soft3);
}

.pagination {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 0.5rem;
  padding: 1rem;
  background: var(--db-light-color);
  border-top: 1px solid var(--db-border);
}

.pagination button {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--db-border-light);
  border-radius: 6px;
  background: var(--db-surface);
  cursor: pointer;
  transition: all 0.2s ease;
}

.pagination button:hover:not(:disabled) {
  background: #667eea;
  color: var(--db-on-accent);
  border-color: #667eea;
}

.pagination button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.page-info {
  padding: 0.5rem 1rem;
  font-size: 0.875rem;
  color: var(--db-text-muted);
}

/* 模态框样式 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1000;
}

.modal-content {
  background: var(--db-surface);
  border-radius: 12px;
  width: 90%;
  max-width: 500px;
  box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04);
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1.5rem;
  border-bottom: 1px solid var(--db-border-gray);
}

.modal-header h3 {
  margin: 0;
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--db-dark-color);
}

.modal-close {
  background: none;
  border: none;
  font-size: 1.25rem;
  cursor: pointer;
  color: var(--db-text-muted);
  padding: 0.25rem;
}

.modal-close:hover {
  color: var(--db-text-body);
}

.modal-body {
  padding: 1.5rem;
}

.form-group {
  margin-bottom: 1rem;
}

.form-group label {
  display: block;
  margin-bottom: 0.5rem;
  font-weight: 500;
  color: var(--db-text-body);
}

.form-input,
.form-textarea {
  width: 100%;
  padding: 0.75rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  font-size: 0.875rem;
  transition: border-color 0.2s ease;
}

.form-input:focus,
.form-textarea:focus {
  outline: none;
  border-color: #667eea;
  box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.1);
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 1.5rem;
  border-top: 1px solid var(--db-border-gray);
}

.btn-cancel,
.btn-confirm {
  padding: 0.75rem 1.5rem;
  border-radius: 8px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-cancel {
  background: var(--db-surface);
  border: 1px solid var(--db-border-light);
  color: var(--db-text-body);
}

.btn-cancel:hover {
  background: var(--db-bg-soft);
}

.btn-confirm {
  background: var(--db-primary-color);
  border: none;
  color: var(--db-on-accent);
}

.btn-confirm:hover:not(:disabled) {
  background: var(--db-primary-dark);
}

.btn-confirm:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 响应式设计 */
@media (max-width: 768px) {
  .query-header {
    flex-direction: column;
    gap: 1rem;
    align-items: stretch;
  }
  
  .query-controls {
    flex-wrap: wrap;
  }
  
  .connection-select {
    width: 100%;
  }
  
  .editor-toolbar {
    flex-direction: column;
    gap: 0.5rem;
    align-items: stretch;
  }
  
  .toolbar-left {
    overflow-x: auto;
    padding-bottom: 0.5rem;
  }
  
  .sql-editor {
    font-size: 12px;
  }
  
  .results-header {
    flex-direction: column;
    gap: 1rem;
    align-items: stretch;
  }
  
  .results-table-wrapper {
    overflow-x: auto;
  }
}
</style>