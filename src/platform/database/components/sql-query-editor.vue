<template>
  <div class="sql-query-editor">
    <div class="query-header">
      <div class="query-title">
        <i class="bi bi-terminal"></i>
        <span>SQL查询编辑器</span>
      </div>
      <div class="query-controls">
        <template v-if="!embedded">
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
        </template>
        <span v-else class="embedded-connection">{{ currentConnection?.name || '' }}<span v-if="selectedDatabase"> / {{ selectedDatabase }}</span></span>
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

    <div class="query-tabs">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="query-tab"
        :class="{ active: tab.id === activeTabId }"
        @click="switchTab(tab.id)"
      >
        <i class="bi bi-file-code"></i>
        <span>{{ tab.title }}</span>
        <button v-if="tabs.length > 1" class="tab-close" @click.stop="closeTab(tab.id)" :title="$t('common.delete')">
          <i class="bi bi-x"></i>
        </button>
      </div>
      <button class="tab-add" @click="addTab" :title="$t('sqlQueryEditor.newQueryTab')">
        <i class="bi bi-plus-lg"></i>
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
      
      <div class="editor-container" :style="editorContainerStyle">
        <div ref="editorHost" class="cm-editor-host"></div>
      </div>
    </div>

    <div class="query-results" v-if="resultColumns.length > 0 || queryResults.length > 0 || queryError || executionMessage">
      <div class="results-header">
        <div class="results-info">
          <i class="bi bi-table"></i>
          <span>{{ executionMessage && resultColumns.length === 0 && queryResults.length === 0 ? '执行结果' : '查询结果' }}</span>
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
        <div class="success-message" v-if="executionMessage">
          <div class="success-title">
            <i class="bi bi-check-circle"></i>
            <strong>{{ executionMessage }}</strong>
          </div>
          <div class="success-details" v-if="executionDetails.length > 0">
            <span v-for="item in executionDetails" :key="item.label" class="detail-item">
              <em>{{ item.label }}</em>{{ item.value }}
            </span>
          </div>
          <div class="receipt-sql" v-if="executionSql">
            <em>执行语句</em>
            <pre>{{ executionSql }}</pre>
          </div>
          <details class="receipt-raw" v-if="executionRaw">
            <summary>服务端原始回执</summary>
            <pre>{{ executionRaw }}</pre>
          </details>
        </div>

        <div class="error-message" v-if="queryError">
          <i class="bi bi-exclamation-triangle"></i>
          <div>
            <strong>查询错误:</strong>
            <p>{{ queryError }}</p>
          </div>
        </div>
        
        <div class="results-table-wrapper" v-else-if="!queryError && !executionMessage">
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
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter, highlightActiveLine,
  drawSelection, placeholder, highlightSpecialChars
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { sql as sqlExtension } from '@codemirror/lang-sql';
import { oneDark } from '@codemirror/theme-one-dark';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { ConnectionService, DatabaseService } from '@/service/database';
import type { ConnectionEntity } from '@/typings/database';
import { getVSCodeBridge, isVSCodeEnvironment } from '@/platform/vscode/bridge';
import { exportDataToCSV } from '../utils/export';
import { clipboardKeymap } from '../utils/cm-clipboard';
import { resolveSqlDialect, formatSqlByParser } from '../utils/sql-format';

const props = defineProps<{
  /** 嵌入模式：由连接/表详情传入，隐藏连接选择器 */
  connection?: ConnectionEntity | null;
  database?: string;
  height?: number;
  compact?: boolean;
}>();

const connectionService = new ConnectionService();
const databaseService = new DatabaseService();
const route = useRoute();
const { t } = useI18n();
const embedded = computed(() => Boolean(props.connection));
const editorContainerStyle = computed(() => props.height ? { height: `${props.height}px` } : {});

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

// 多标签页：每个标签独立保存 SQL，连接/数据库沿用当前选择
interface QueryTab { id: string; title: string; sql: string }
let tabSeq = 1;
const tabs = ref<QueryTab[]>([{ id: '1', title: '查询 1', sql: '' }]);
const activeTabId = ref('1');
const activeTab = computed(() => tabs.value.find(tab => tab.id === activeTabId.value) || tabs.value[0]);
const querySql = computed({
  get: () => activeTab.value?.sql || '',
  set: value => { if (activeTab.value) activeTab.value.sql = value; }
});

// 响应式数据
const selectedConnection = ref(props.connection?.id || '');
const selectedDatabase = ref(props.database || '');
const connections = ref<ConnectionEntity[]>([]);
const databases = ref<string[]>([]);
const queryResults = ref<any[]>([]);
const exporting = ref(false);
const resultColumns = ref<string[]>([]);
const savedQueries = ref<SavedQuery[]>([]);
const isExecuting = ref(false);
const queryError = ref('');
const executionMessage = ref('');
const executionDetails = ref<{ label: string; value: string }[]>([]);
const executionSql = ref('');
const executionRaw = ref('');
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

// CodeMirror 编辑器
const editorHost = ref<HTMLDivElement | null>(null);
/** 用 Compartment 热替换方言/补全，避免 schema 异步加载时销毁编辑器、丢失光标和撤销历史。 */
const languageCompartment = new Compartment();
const tabStates = new Map<string, EditorState>();
let editorView: EditorView | null = null;
const sqlSchema = ref<Record<string, string[]>>({});
const schemaCache = new Map<string, Record<string, string[]>>();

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

/** 写语句 / DDL 通常不返回结果集，需要单独给出执行成功与影响行数反馈。 */
const NON_QUERY_PREFIX =
  /^(insert|update|delete|create|alter|drop|truncate|replace|merge|rename|grant|revoke|set|use|begin|commit|rollback|call|do|load\s+data)\b/i;

function isNonQuerySql(sql: string): boolean {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  return NON_QUERY_PREFIX.test(cleaned);
}

/** 逐层解包 { ret, msg, data } 信封，兼容直连与远程代理多层包装。 */
function unwrapEnvelope(value: any): any {
  let cur = value;
  for (let i = 0; i < 4 && cur && typeof cur === 'object' && !Array.isArray(cur); i++) {
    if ('ret' in cur && 'data' in cur) cur = cur.data;
    else break;
  }
  return cur;
}

interface WriteReceipt {
  affectedRows?: number;
  matchedRows?: number;
  changedRows?: number;
  insertId?: number | string;
  warningCount?: number;
  info?: string;
}

/** 从 MySQL info（如 "Rows matched: 1  Changed: 0  Warnings: 0"）补全匹配/变更行数。 */
function parseMysqlInfo(info?: string): Partial<WriteReceipt> {
  const out: Partial<WriteReceipt> = {};
  if (typeof info !== 'string') return out;
  const matched = info.match(/Rows matched:\s*(\d+)/i);
  const changed = info.match(/Changed:\s*(\d+)/i);
  const warnings = info.match(/Warnings:\s*(\d+)/i);
  if (matched) out.matchedRows = Number(matched[1]);
  if (changed) out.changedRows = Number(changed[1]);
  if (warnings) out.warningCount = Number(warnings[1]);
  return out;
}

/** 兼容 MySQL ResultSetHeader（affectedRows/info）与 SQLite changes 等写回执。 */
function extractWriteReceipt(result: any): WriteReceipt {
  const items = Array.isArray(result) ? result.slice(0, 2) : [result];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const keys = Object.keys(item);
    if (!keys.some((k) => ['affectedRows', 'changes', 'rowCount', 'insertId', 'info'].includes(k))) {
      continue;
    }
    const affected = item.affectedRows ?? item.changes ?? item.rowCount;
    const info = typeof item.info === 'string' ? item.info : undefined;
    const parsed = parseMysqlInfo(info);
    return {
      ...(typeof affected === 'number' && Number.isFinite(affected) ? { affectedRows: affected } : {}),
      ...parsed,
      ...(item.insertId !== undefined && item.insertId !== null && item.insertId !== 0
        ? { insertId: item.insertId }
        : {}),
      ...(typeof item.warningCount === 'number' ? { warningCount: item.warningCount } : {}),
      ...(info ? { info } : {}),
    };
  }
  return {};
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

const currentConnection = computed(
  () => connections.value.find(c => String(c.id) === String(selectedConnection.value)) || props.connection || null
);
const currentDbType = computed(() => currentConnection.value?.type || '');

function updateCursorInfo() {
  if (!editorView) return;
  const pos = editorView.state.selection.main.head;
  const before = editorView.state.doc.sliceString(0, pos);
  const lines = before.split('\n');
  currentLine.value = lines.length;
  currentColumn.value = (lines[lines.length - 1] || '').length + 1;
}

function buildEditorExtensions() {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    placeholder('在此输入 SQL 查询语句...'),
    languageCompartment.of(sqlExtension({
      dialect: resolveSqlDialect(currentDbType.value), schema: sqlSchema.value, upperCaseKeywords: true
    })),
    oneDark,
    EditorView.lineWrapping,
    clipboardKeymap,
    keymap.of([
      { key: 'Mod-Enter', preventDefault: true, run: () => { void executeQuery(); return true; } },
      indentWithTab,
      ...defaultKeymap,
      ...historyKeymap
    ]),
    EditorView.updateListener.of(update => {
      if (update.docChanged) querySql.value = update.state.doc.toString();
      if (update.docChanged || update.selectionSet) updateCursorInfo();
    })
  ];
}

function initEditor() {
  if (!editorHost.value) return;
  editorView?.destroy();
  editorView = new EditorView({
    state: EditorState.create({ doc: querySql.value, extensions: buildEditorExtensions() }),
    parent: editorHost.value
  });
  updateCursorInfo();
}

function reconfigureLanguage() {
  tabStates.clear();
  if (!editorView) return;
  editorView.dispatch({
    effects: languageCompartment.reconfigure(sqlExtension({
      dialect: resolveSqlDialect(currentDbType.value), schema: sqlSchema.value, upperCaseKeywords: true
    }))
  });
}

/** 按当前连接/库拉取表与列，供 CodeMirror 自动补全使用；按连接+库缓存。 */
async function loadSchema() {
  const connId = String(selectedConnection.value || '');
  const db = String(selectedDatabase.value || '');
  if (!connId || !db) {
    if (Object.keys(sqlSchema.value).length) { sqlSchema.value = {}; reconfigureLanguage(); }
    return;
  }
  const key = `${connId}::${db}`;
  if (schemaCache.has(key)) {
    sqlSchema.value = schemaCache.get(key) || {};
    reconfigureLanguage();
    return;
  }
  try {
    const info: any = await databaseService.getDatabaseInfo(connId, db);
    const tables = info?.data?.tables || info?.tables || [];
    const schema: Record<string, string[]> = {};
    for (const item of tables.slice(0, 30)) {
      const name = typeof item === 'string' ? item : item?.name;
      if (!name) continue;
      try {
        const detail: any = await databaseService.getTableInfo(connId, db, name);
        schema[name] = (detail?.data?.columns || detail?.columns || [])
          .map((col: any) => col?.name).filter(Boolean);
      } catch {
        schema[name] = [];
      }
    }
    schemaCache.set(key, schema);
    sqlSchema.value = schema;
    reconfigureLanguage();
  } catch (error) {
    console.warn('加载 SQL 补全元数据失败:', error);
  }
}

function insertSnippet(snippet: any) {
  if (!editorView) return;
  const pos = editorView.state.selection.main.head;
  editorView.dispatch({
    changes: { from: pos, insert: snippet.template },
    selection: { anchor: pos + snippet.template.length }
  });
  editorView.focus();
}

function addTab() {
  tabSeq += 1;
  const id = String(tabSeq);
  tabs.value.push({ id, title: `查询 ${tabSeq}`, sql: '' });
  activeTabId.value = id;
  nextTick(() => { editorView?.focus(); });
}

function stateForTab(tab: QueryTab): EditorState {
  const cached = tabStates.get(tab.id);
  if (cached) return cached;
  return EditorState.create({ doc: tab.sql, extensions: buildEditorExtensions() });
}

function switchTab(id: string) {
  if (id === activeTabId.value) return;
  // 每个标签保存自己的 EditorState（含 history），避免 Ctrl+Z 回退到别的标签的内容
  if (editorView) tabStates.set(activeTabId.value, editorView.state);
  activeTabId.value = id;
  if (editorView && activeTab.value) {
    editorView.setState(stateForTab(activeTab.value));
    updateCursorInfo();
  }
}

function closeTab(id: string) {
  if (tabs.value.length <= 1) return;
  tabStates.delete(id);
  const index = tabs.value.findIndex(tab => tab.id === id);
  tabs.value.splice(index, 1);
  if (activeTabId.value === id) {
    const nextId = tabs.value[Math.max(0, index - 1)]?.id || tabs.value[0]?.id || '1';
    activeTabId.value = nextId;
    const next = tabs.value.find(tab => tab.id === nextId);
    if (editorView && next) {
      editorView.setState(stateForTab(next));
      updateCursorInfo();
    }
  }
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
  executionMessage.value = '';
  executionDetails.value = [];
  executionSql.value = '';
  executionRaw.value = '';
  queryResults.value = [];
  resultColumns.value = [];
  currentPage.value = 1;
  isExecuting.value = true;

  try {
    const response = await databaseService.executeQuery(connectionId, sql, database);
    const envelope = unwrapEnvelope(response);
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

    const durationMs = Date.now() - start;
    let affectedRows = 0;
    if (rawColumns.length === 0 && isNonQuerySql(sql)) {
      const receipt = extractWriteReceipt(envelope);
      affectedRows = receipt.affectedRows ?? 0;
      queryResults.value = [];
      resultColumns.value = [];
      executionMessage.value = `执行成功${receipt.affectedRows !== undefined ? `，影响 ${receipt.affectedRows} 行` : ''} · 耗时 ${durationMs} ms`;
      executionSql.value = sql;
      executionDetails.value = [
        { label: '语句类型', value: getSqlType(sql) },
        { label: '目标', value: `${connectionName || connectionId}${database ? ' / ' + database : ''}` },
        ...(receipt.affectedRows !== undefined ? [{ label: '影响行数', value: String(receipt.affectedRows) }] : []),
        ...(receipt.matchedRows !== undefined ? [{ label: '匹配行数', value: String(receipt.matchedRows) }] : []),
        ...(receipt.changedRows !== undefined ? [{ label: '变更行数', value: String(receipt.changedRows) }] : []),
        ...(receipt.insertId !== undefined ? [{ label: '插入 ID', value: String(receipt.insertId) }] : []),
        ...(receipt.warningCount !== undefined ? [{ label: '警告数', value: String(receipt.warningCount) }] : []),
        { label: '耗时', value: `${durationMs} ms` },
      ];
      try {
        const raw = JSON.stringify(envelope, null, 2);
        executionRaw.value = raw && raw.length > 2000 ? raw.slice(0, 2000) + '\n…（已截断）' : raw || '';
      } catch {
        executionRaw.value = String(envelope ?? '');
      }
    }

    appendQueryHistory({
      id: String(Date.now()),
      type: getSqlType(sql),
      sql,
      timestamp: new Date().toISOString(),
      executionTime: durationMs,
      status: 'success',
      connectionId,
      connectionName,
      isFavorite: false,
      affectedRows,
      returnedRows: queryResults.value.length,
      resultPreview: {
        columns: resultColumns.value,
        data: queryResults.value.slice(0, 5)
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
  const formatted = formatSqlByParser(querySql.value, currentDbType.value);
  if (!formatted) return;
  querySql.value = formatted;
  if (editorView) {
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: formatted }
    });
  }
}

function clearQuery() {
  querySql.value = '';
  queryError.value = '';
  executionMessage.value = '';
  executionDetails.value = [];
  executionSql.value = '';
  executionRaw.value = '';
  queryResults.value = [];
  currentPage.value = 1;
}

function clearResults() {
  queryResults.value = [];
  resultColumns.value = [];
  queryError.value = '';
  executionMessage.value = '';
  executionDetails.value = [];
  executionSql.value = '';
  executionRaw.value = '';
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
    editorView?.focus();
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

  if (!embedded.value) {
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
  }

  nextTick(() => {
    initEditor();
    void loadSchema();
  });
});

onBeforeUnmount(() => {
  editorView?.destroy();
  editorView = null;
});

// querySql 是标签页内容的投影；外部赋值时同步回编辑器，编辑器输入时不重复写回
watch(querySql, value => {
  if (editorView && editorView.state.doc.toString() !== value) {
    editorView.dispatch({
      changes: { from: 0, to: editorView.state.doc.length, insert: value }
    });
  }
  updateCursorInfo();
});

watch([selectedConnection, selectedDatabase], () => {
  void loadSchema();
});

// 嵌入模式：同一面板复用时 props 会变化，必须同步执行目标，否则 SQL 打到旧连接/旧库
watch(() => [props.connection?.id, props.database], ([connectionId, database]) => {
  if (!embedded.value) return;
  selectedConnection.value = String(connectionId || '');
  selectedDatabase.value = String(database || '');
}, { immediate: true });
</script>

<style scoped>
.sql-query-editor {
  display: flex;
  flex-direction: column;
  width: 100%;
  flex: 1;
  min-width: 0;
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
  padding: 0.35rem 0.75rem;
  border: 1px solid var(--db-border-light);
  border-radius: 6px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.query-controls button:hover:not(:disabled) {
  background: var(--db-bg-soft);
}

.query-controls button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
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
  background: var(--db-bg-soft);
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

.cm-editor-host {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.cm-editor-host :deep(.cm-editor) {
  height: 100%;
  font-size: 14px;
}

.cm-editor-host :deep(.cm-focused) {
  outline: none;
}

.query-tabs {
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 0.25rem 1rem 0;
  background: var(--db-bg-soft3);
  border-bottom: 1px solid var(--db-border);
  overflow-x: auto;
}

.query-tab {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.35rem 0.6rem;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  color: var(--db-text-muted);
  font-size: 0.8rem;
  white-space: nowrap;
  cursor: pointer;
}

.query-tab.active {
  background: var(--db-surface);
  border-color: var(--db-border);
  color: var(--db-text-body);
}

.tab-close {
  border: none;
  background: transparent;
  color: inherit;
  padding: 0 0 0 0.15rem;
  cursor: pointer;
}

.tab-add {
  border: none;
  background: transparent;
  color: var(--db-text-muted);
  padding: 0.35rem 0.6rem;
  cursor: pointer;
}

.embedded-connection {
  font-size: 0.8rem;
  color: var(--db-text-muted);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.results-content {
  flex: 1;
  overflow: hidden;
}

.success-message {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1rem 1.5rem;
  background: var(--db-success-bg);
  border-left: 4px solid #10b981;
  color: var(--db-success-fg);
}

.success-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.success-message i {
  color: #10b981;
  font-size: 1.25rem;
}

.success-details {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  font-size: 0.8125rem;
}

.detail-item {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.625rem;
  border: 1px solid var(--db-border-light);
  border-radius: 6px;
  background: var(--db-surface);
  color: var(--db-text-body);
}

.detail-item em,
.receipt-sql em {
  font-style: normal;
  color: var(--db-text-muted);
}

.receipt-sql,
.receipt-raw {
  font-size: 0.8125rem;
  color: var(--db-text-body);
}

.receipt-sql pre,
.receipt-raw pre {
  margin: 0.375rem 0 0 0;
  padding: 0.625rem 0.75rem;
  border-radius: 6px;
  background: var(--db-bg-soft);
  font-family: monospace;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 220px;
  overflow: auto;
}

.receipt-raw summary {
  cursor: pointer;
  color: var(--db-text-muted);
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
  background: var(--db-bg-soft);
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
  background: var(--db-surface);
  border: 1px solid var(--db-border-light);
  color: var(--db-text-body);
}

.btn-confirm:hover:not(:disabled) {
  background: var(--db-bg-soft);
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