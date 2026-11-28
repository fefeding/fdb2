<template>
  <div class="query-history">
    <div class="history-header">
      <div class="header-title">
        <i class="bi bi-clock-history"></i>
        <span>{{ $t('queryHistory.title') }}</span>
      </div>
      <div class="header-controls">
        <div class="search-box">
          <i class="bi bi-search"></i>
          <input 
            type="text" 
            v-model="searchQuery" 
            :placeholder="$t('queryHistory.searchPlaceholder')"
            @input="handleSearch"
          >
        </div>
        <select v-model="filterType" class="filter-select" @change="filterQueries">
          <option value="all">{{ $t('queryHistory.allTypes') }}</option>
          <option value="SELECT">SELECT</option>
          <option value="INSERT">INSERT</option>
          <option value="UPDATE">UPDATE</option>
          <option value="DELETE">DELETE</option>
          <option value="CREATE">CREATE</option>
          <option value="ALTER">ALTER</option>
          <option value="DROP">DROP</option>
        </select>
        <button class="btn-clear-history" @click="confirmClearHistory">
          <i class="bi bi-trash"></i>
          <span>{{ $t('queryHistory.clearHistory') }}</span>
        </button>
      </div>
    </div>

    <div class="history-content">
      <!-- 统计信息 -->
      <div class="stats-section">
        <div class="stat-card">
          <div class="stat-icon">
            <i class="bi bi-clock"></i>
          </div>
          <div class="stat-info">
            <div class="stat-number">{{ totalQueries }}</div>
            <div class="stat-label">{{ $t('queryHistory.totalQueries') }}</div>
          </div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">
            <i class="bi bi-lightning"></i>
          </div>
          <div class="stat-info">
            <div class="stat-number">{{ recentQueries.length }}</div>
            <div class="stat-label">{{ $t('queryHistory.todayQueries') }}</div>
          </div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">
            <i class="bi bi-star"></i>
          </div>
          <div class="stat-info">
            <div class="stat-number">{{ favoriteQueries.length }}</div>
            <div class="stat-label">{{ $t('queryHistory.favoriteQueries') }}</div>
          </div>
        </div>
        <div class="stat-card">
          <div class="stat-icon">
            <i class="bi bi-activity"></i>
          </div>
          <div class="stat-info">
            <div class="stat-number">{{ Math.round(averageExecutionTime) }}ms</div>
            <div class="stat-label">{{ $t('queryHistory.avgExecTime') }}</div>
          </div>
        </div>
      </div>

      <!-- 快速筛选标签 -->
      <div class="quick-filters">
        <button 
          class="filter-tag"
          :class="{ active: activeFilter === 'all' }"
          @click="setActiveFilter('all')"
        >
          <i class="bi bi-grid"></i>
          <span>{{ $t('queryHistory.filterAll') }}</span>
        </button>
        <button 
          class="filter-tag"
          :class="{ active: activeFilter === 'recent' }"
          @click="setActiveFilter('recent')"
        >
          <i class="bi bi-clock"></i>
          <span>{{ $t('queryHistory.filterRecent') }}</span>
        </button>
        <button 
          class="filter-tag"
          :class="{ active: activeFilter === 'favorites' }"
          @click="setActiveFilter('favorites')"
        >
          <i class="bi bi-star"></i>
          <span>{{ $t('queryHistory.filterFavorites') }}</span>
        </button>
        <button 
          class="filter-tag"
          :class="{ active: activeFilter === 'slow' }"
          @click="setActiveFilter('slow')"
        >
          <i class="bi bi-exclamation-triangle"></i>
          <span>{{ $t('queryHistory.filterSlow') }}</span>
        </button>
        <button 
          class="filter-tag"
          :class="{ active: activeFilter === 'failed' }"
          @click="setActiveFilter('failed')"
        >
          <i class="bi bi-x-circle"></i>
          <span>{{ $t('queryHistory.filterFailed') }}</span>
        </button>
      </div>

      <!-- 查询列表 -->
      <div class="queries-list">
        <div class="list-header">
          <div class="list-title">
            <span>{{ $t('queryHistory.queryRecords', { count: filteredQueries.length }) }}</span>
          </div>
          <div class="list-actions">
            <button class="btn-export" @click="exportHistory">
              <i class="bi bi-download"></i>
              <span>{{ $t('queryHistory.exportBtn') }}</span>
            </button>
          </div>
        </div>

        <div class="query-items">
          <div 
            v-for="query in paginatedQueries" 
            :key="query.id"
            class="query-item"
            :class="{ 
              'expanded': expandedQuery === query.id,
              'failed': query.status === 'failed',
              'slow': query.executionTime > 2000
            }"
          >
            <div class="query-header" @click="toggleExpand(query.id)">
              <div class="query-info">
                <div class="query-type-badge" :class="query.type.toLowerCase()">
                  {{ query.type }}
                </div>
                <div class="query-summary">
                  <span class="query-text">{{ truncateSql(query.sql) }}</span>
                </div>
                <div class="query-meta">
                  <span class="execution-time" :class="getExecutionTimeClass(query.executionTime)">
                    {{ query.executionTime }}ms
                  </span>
                  <span class="timestamp">{{ formatTime(query.timestamp) }}</span>
                  <span class="connection">{{ query.connectionName }}</span>
                </div>
              </div>
              <div class="query-actions">
                <button 
                  class="btn-favorite"
                  :class="{ 'active': query.isFavorite }"
                  @click.stop="toggleFavorite(query)"
                  :title="query.isFavorite ? $t('queryHistory.unfavorite') : $t('queryHistory.addFavorite')"
                >
                  <i class="bi bi-star-fill" v-if="query.isFavorite"></i>
                  <i class="bi bi-star" v-else></i>
                </button>
                <button 
                  class="btn-execute"
                  @click.stop="executeQuery(query)"
                  :title="$t('queryHistory.reExecute')"
                >
                  <i class="bi bi-play-fill"></i>
                </button>
                <button 
                  class="btn-copy"
                  @click.stop="copyQuery(query)"
                  :title="$t('queryHistory.copySQL')"
                >
                  <i class="bi bi-clipboard"></i>
                </button>
                <button 
                  class="btn-delete"
                  @click.stop="deleteQuery(query)"
                  :title="$t('queryHistory.deleteRecord')"
                >
                  <i class="bi bi-trash"></i>
                </button>
              </div>
            </div>
            
            <div class="query-details" v-show="expandedQuery === query.id">
              <div class="details-tabs">
                <button 
                  class="tab-btn"
                  :class="{ active: activeDetailTab === 'sql' }"
                  @click="activeDetailTab = 'sql'"
                >
                  <span>{{ $t('queryHistory.sqlStatement') }}</span>
                </button>
                <button 
                  class="tab-btn"
                  :class="{ active: activeDetailTab === 'result' }"
                  @click="activeDetailTab = 'result'"
                  v-if="query.status === 'success'"
                >
                  <span>{{ $t('queryHistory.execResult') }}</span>
                </button>
                <button 
                  class="tab-btn"
                  :class="{ active: activeDetailTab === 'error' }"
                  @click="activeDetailTab = 'error'"
                  v-if="query.status === 'failed'"
                >
                  <span>{{ $t('queryHistory.errorInfo') }}</span>
                </button>
                <button 
                  class="tab-btn"
                  :class="{ active: activeDetailTab === 'plan' }"
                  @click="activeDetailTab = 'plan'"
                >
                  <span>{{ $t('queryHistory.execPlan') }}</span>
                </button>
              </div>
              
              <div class="details-content">
                <div class="detail-panel" v-if="activeDetailTab === 'sql'">
                  <div class="sql-editor">
                    <pre><code>{{ query.sql }}</code></pre>
                    <button class="btn-copy-sql" @click="copySql(query.sql)">
                      <i class="bi bi-clipboard"></i>
                      {{ $t('queryHistory.copyBtn') }}
                    </button>
                  </div>
                </div>
                
                <div class="detail-panel" v-if="activeDetailTab === 'result' && query.status === 'success'">
                  <div class="result-info">
                    <div class="result-stat">
                      <span class="stat-label">{{ $t('queryHistory.affectedRowsLabel') }}</span>
                      <span class="stat-value">{{ query.affectedRows || 0 }}</span>
                    </div>
                    <div class="result-stat">
                      <span class="stat-label">{{ $t('queryHistory.returnedRowsLabel') }}</span>
                      <span class="stat-value">{{ query.returnedRows || 0 }}</span>
                    </div>
                    <div class="result-stat">
                      <span class="stat-label">{{ $t('queryHistory.execTimeLabel') }}</span>
                      <span class="stat-value">{{ query.executionTime }}ms</span>
                    </div>
                  </div>
                  <div class="result-preview" v-if="query.resultPreview">
                    <table class="preview-table">
                      <thead>
                        <tr>
                          <th v-for="column in query.resultPreview.columns" :key="column">
                            {{ column }}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="(row, index) in query.resultPreview.data" :key="index">
                          <td v-for="column in query.resultPreview.columns" :key="column">
                            {{ row[column] }}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
                
                <div class="detail-panel" v-if="activeDetailTab === 'error' && query.status === 'failed'">
                  <div class="error-message">
                    <i class="bi bi-exclamation-triangle"></i>
                    <div class="error-content">
                      <h4>{{ $t('queryHistory.execError') }}</h4>
                      <pre>{{ query.errorMessage }}</pre>
                    </div>
                  </div>
                </div>
                
                <div class="detail-panel" v-if="activeDetailTab === 'plan'">
                  <div class="execution-plan">
                    <pre>{{ query.executionPlan || $t('queryHistory.noPlanData') }}</pre>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 分页 -->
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

    <!-- 确认清空对话框 -->
    <div class="modal-overlay" v-if="showClearConfirm">
      <div class="modal-content">
        <div class="modal-header">
          <h3>{{ $t('queryHistory.confirmClearTitle') }}</h3>
          <button class="modal-close" @click="showClearConfirm = false">
            <i class="bi bi-x-lg"></i>
          </button>
        </div>
        <div class="modal-body">
          <p>{{ $t('queryHistory.confirmClearMsg') }}</p>
        </div>
        <div class="modal-footer">
          <button class="btn-cancel" @click="showClearConfirm = false">{{ $t('common.cancel') }}</button>
          <button class="btn-confirm" @click="clearHistory">{{ $t('common.confirm') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { getVSCodeBridge, isVSCodeEnvironment } from '@/platform/vscode/bridge';
import { copyToClipboard } from '../utils/helpers';

const { t } = useI18n();
const router = useRouter();

const HISTORY_STORAGE_KEY = 'fdb2.queryHistory';
const HISTORY_STATE_KEY = 'queryHistory';

interface ResultPreview {
  columns: string[];
  data: any[];
}

interface QueryRecord {
  id: string;
  type: string;
  sql: string;
  timestamp: Date;
  executionTime: number;
  status: 'success' | 'failed';
  connectionId: string;
  connectionName: string;
  database?: string;
  isFavorite: boolean;
  affectedRows: number;
  returnedRows: number;
  errorMessage?: string;
  executionPlan?: string;
  resultPreview?: ResultPreview;
}

/**
 * 共享查询历史存储：桌面端写 localStorage，VSCode webview 写宿主 state。
 * 同时兼容本组件记录与 VSCode QueryPanel 的 { id, time, connectionId, connectionName, sql }。
 */
function deriveQueryType(sql: string): string {
  const match = sql.trim().match(/^[A-Za-z]+/);
  return match ? match[0].toUpperCase() : 'SQL';
}

function toDate(value: any): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function normalizeQueryRecord(raw: any): QueryRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const sql = typeof raw.sql === 'string' ? raw.sql : '';
  if (!sql.trim()) return null;

  const preview = raw.resultPreview || raw.preview;
  const columns = Array.isArray(preview?.columns) ? preview.columns.map(String) : [];
  const data = Array.isArray(preview?.data) ? preview.data : [];

  return {
    id: String(raw.id ?? `${Date.now()}-${Math.random()}`),
    type: deriveQueryType(sql),
    sql,
    timestamp: toDate(raw.timestamp ?? raw.time),
    executionTime: Number(raw.executionTime ?? raw.durationMs ?? 0) || 0,
    status: raw.status === 'failed' || raw.status === 'error' ? 'failed' : 'success',
    connectionId: String(raw.connectionId ?? ''),
    connectionName: String(raw.connectionName ?? raw.connection ?? ''),
    database: raw.database ? String(raw.database) : undefined,
    isFavorite: Boolean(raw.isFavorite ?? raw.favorite ?? false),
    affectedRows: Number(raw.affectedRows ?? 0) || 0,
    returnedRows: Number(raw.returnedRows ?? 0) || 0,
    errorMessage: raw.errorMessage ? String(raw.errorMessage) : undefined,
    executionPlan: raw.executionPlan ? String(raw.executionPlan) : undefined,
    resultPreview: columns.length > 0 ? { columns, data } : undefined
  };
}

function readHistoryStore(): QueryRecord[] {
  let rawRecords: any[] = [];
  if (isVSCodeEnvironment()) {
    const state = getVSCodeBridge().getState() || {};
    rawRecords = Array.isArray(state[HISTORY_STATE_KEY]) ? state[HISTORY_STATE_KEY] : [];
  } else if (typeof localStorage !== 'undefined') {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || '[]');
      rawRecords = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      console.warn('读取查询历史失败:', e);
    }
  }
  return rawRecords.map(normalizeQueryRecord).filter((item): item is QueryRecord => item !== null);
}

function persistHistoryStore(records: QueryRecord[]) {
  const plain = records.map((record) => ({
    ...record,
    timestamp: record.timestamp.toISOString()
  }));
  if (isVSCodeEnvironment()) {
    const bridge = getVSCodeBridge();
    bridge.setState({ ...(bridge.getState() || {}), [HISTORY_STATE_KEY]: plain });
    return;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(plain));
    } catch (e) {
      console.warn('保存查询历史失败:', e);
    }
  }
}

// 响应式数据
const searchQuery = ref('');
const filterType = ref('all');
const activeFilter = ref('all');
const expandedQuery = ref<string | null>(null);
const activeDetailTab = ref('sql');
const currentPage = ref(1);
const pageSize = ref(20);
const showClearConfirm = ref(false);

// 查询历史：来自共享存储（桌面 localStorage / VSCode webview state）
const queryHistory = ref<QueryRecord[]>([]);

// 计算属性
const totalQueries = computed(() => queryHistory.value.length);

const recentQueries = computed(() => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return queryHistory.value.filter(q => q.timestamp >= today);
});

const favoriteQueries = computed(() => 
  queryHistory.value.filter(q => q.isFavorite)
);

const averageExecutionTime = computed(() => {
  const successfulQueries = queryHistory.value.filter(q => q.status === 'success');
  if (successfulQueries.length === 0) return 0;
  const total = successfulQueries.reduce((sum, q) => sum + q.executionTime, 0);
  return total / successfulQueries.length;
});

const filteredQueries = computed(() => {
  let filtered = queryHistory.value;
  
  // 搜索过滤
  if (searchQuery.value) {
    const query = searchQuery.value.toLowerCase();
    filtered = filtered.filter(q => 
      q.sql.toLowerCase().includes(query) ||
      q.connectionName.toLowerCase().includes(query)
    );
  }
  
  // 类型过滤
  if (filterType.value !== 'all') {
    filtered = filtered.filter(q => q.type === filterType.value);
  }
  
  // 快速筛选
  switch (activeFilter.value) {
    case 'recent':
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      filtered = filtered.filter(q => q.timestamp >= today);
      break;
    case 'favorites':
      filtered = filtered.filter(q => q.isFavorite);
      break;
    case 'slow':
      filtered = filtered.filter(q => q.executionTime > 2000);
      break;
    case 'failed':
      filtered = filtered.filter(q => q.status === 'failed');
      break;
  }
  
  // 按时间倒序
  return [...filtered].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
});

const totalPages = computed(() => 
  Math.ceil(filteredQueries.value.length / pageSize.value)
);

const paginatedQueries = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  const end = start + pageSize.value;
  return filteredQueries.value.slice(start, end);
});

// 方法
function handleSearch() {
  currentPage.value = 1;
}

function filterQueries() {
  currentPage.value = 1;
}

function setActiveFilter(filter: string) {
  activeFilter.value = filter;
  currentPage.value = 1;
}

function toggleExpand(queryId: string) {
  expandedQuery.value = expandedQuery.value === queryId ? null : queryId;
  activeDetailTab.value = 'sql';
}

function toggleFavorite(query: QueryRecord) {
  query.isFavorite = !query.isFavorite;
  persistHistoryStore(queryHistory.value);
}

function executeQuery(query: QueryRecord) {
  // 跳转到 SQL 编辑器并带上 SQL/连接信息
  router.push({
    path: '/database/sql-query',
    query: {
      sql: query.sql,
      connectionId: query.connectionId,
      database: query.database || ''
    }
  }).catch((error) => {
    console.warn('跳转 SQL 编辑器失败:', error);
  });
}

function copyQuery(query: any) {
  copySql(query.sql);
}

function copySql(sql: string) {
  copyToClipboard(sql).then((ok) => {
    // 这里可以显示复制成功提示
    if (ok) console.log('SQL已复制到剪贴板');
  });
}

function deleteQuery(query: QueryRecord) {
  const next = queryHistory.value.filter(q => q.id !== query.id);
  if (next.length !== queryHistory.value.length) {
    queryHistory.value = next;
    persistHistoryStore(next);
  }
}

function truncateSql(sql: string, maxLength = 80): string {
  if (sql.length <= maxLength) return sql;
  return sql.substring(0, maxLength) + '...';
}

function formatTime(timestamp: Date): string {
  const now = new Date();
  const diff = now.getTime() - timestamp.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  
  if (minutes < 1) return t('queryHistory.justNow');
  if (minutes < 60) return t('queryHistory.minutesAgo', { n: minutes });
  if (hours < 24) return t('queryHistory.hoursAgo', { n: hours });
  if (days < 7) return t('queryHistory.daysAgo', { n: days });
  
  return timestamp.toLocaleDateString('zh-CN');
}

function getExecutionTimeClass(time: number): string {
  if (time < 100) return 'fast';
  if (time < 1000) return 'normal';
  if (time < 2000) return 'slow';
  return 'very-slow';
}

function confirmClearHistory() {
  showClearConfirm.value = true;
}

function clearHistory() {
  queryHistory.value = [];
  persistHistoryStore([]);
  showClearConfirm.value = false;
  currentPage.value = 1;
}

function exportHistory() {
  const data = filteredQueries.value.map(q => ({
    [t('queryHistory.exportTime')]: q.timestamp.toLocaleString(),
    [t('queryHistory.exportType')]: q.type,
    [t('queryHistory.exportConnection')]: q.connectionName,
    [t('queryHistory.exportExecTime')]: q.executionTime + 'ms',
    [t('queryHistory.exportStatus')]: q.status,
    SQL: q.sql
  }));
  if (data.length === 0) return;

  const csv = [
    Object.keys(data[0] || {}).join(','),
    ...data.map(row => Object.values(row).map(v => `"${v}"`).join(','))
  ].join('\n');
  
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `query_history_${new Date().getTime()}.csv`;
  link.click();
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
onMounted(() => {
  queryHistory.value = readHistoryStore();
});
</script>

<style scoped>
.query-history {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
  border-radius: 12px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  overflow: hidden;
}

.history-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem 1.5rem;
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-border) 100%);
  border-bottom: 1px solid var(--db-gray-medium);
}

.header-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 600;
  color: var(--db-dark-color);
  font-size: 1.1rem;
}

.header-controls {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-box i {
  position: absolute;
  left: 0.75rem;
  color: var(--db-darker-color);
  font-size: 0.875rem;
}

.search-box input {
  padding: 0.5rem 0.75rem 0.5rem 2.25rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  font-size: 0.875rem;
  width: 250px;
}

.search-box input:focus {
  outline: none;
  border-color: #667eea;
  box-shadow: 0 0 0 3px rgba(102, 126, 234, 0.1);
}

.filter-select {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  font-size: 0.875rem;
}

.btn-clear-history {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  border: 1px solid #ef4444;
  border-radius: 8px;
  background: var(--db-surface);
  color: #ef4444;
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-clear-history:hover {
  background: #ef4444;
  color: var(--db-on-accent);
}

.history-content {
  flex: 1;
  overflow-y: auto;
  padding: 1.5rem;
}

/* 统计卡片 */
.stats-section {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 1rem;
  margin-bottom: 2rem;
}

.stat-card {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 1.25rem;
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-gray-light) 100%);
  border: 1px solid var(--db-border);
  border-radius: 12px;
  transition: all 0.2s ease;
}

.stat-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
}

.stat-icon {
  width: 48px;
  height: 48px;
  background: var(--db-primary-color);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 1.25rem;
}

.stat-info {
  flex: 1;
}

.stat-number {
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--db-dark-color);
  margin-bottom: 0.25rem;
}

.stat-label {
  font-size: 0.875rem;
  color: var(--db-darker-color);
}

/* 快速筛选 */
.quick-filters {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 2rem;
  flex-wrap: wrap;
}

.filter-tag {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 20px;
  background: var(--db-surface);
  color: var(--db-darker-color);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.filter-tag:hover {
  background: var(--db-bg-soft);
  border-color: var(--db-text-faint);
}

.filter-tag.active {
  background: var(--db-primary-color);
  color: var(--db-on-accent);
  border-color: transparent;
}

/* 查询列表 */
.queries-list {
  flex: 1;
}

.list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.list-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--db-dark-color);
}

.list-actions {
  display: flex;
  gap: 0.5rem;
}

.btn-export {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  border: 1px solid #667eea;
  border-radius: 8px;
  background: var(--db-surface);
  color: #667eea;
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-export:hover {
  background: #667eea;
  color: var(--db-on-accent);
}

.query-items {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.query-item {
  border: 1px solid var(--db-border-gray);
  border-radius: 12px;
  overflow: hidden;
  transition: all 0.2s ease;
}

.query-item:hover {
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
}

.query-item.failed {
  border-left: 4px solid #ef4444;
}

.query-item.slow {
  border-left: 4px solid #f59e0b;
}

.query-item.expanded {
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.15);
}

.query-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem 1.25rem;
  cursor: pointer;
  transition: background-color 0.2s ease;
}

.query-header:hover {
  background: var(--db-light-color);
}

.query-info {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 1rem;
  min-width: 0;
}

.query-type-badge {
  padding: 0.25rem 0.75rem;
  border-radius: 20px;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--db-on-accent);
  white-space: nowrap;
}

.query-type-badge.select { background: #3b82f6; }
.query-type-badge.insert { background: #10b981; }
.query-type-badge.update { background: #f59e0b; }
.query-type-badge.delete { background: #ef4444; }
.query-type-badge.create { background: #8b5cf6; }
.query-type-badge.alter { background: #06b6d4; }
.query-type-badge.drop { background: #dc2626; }

.query-summary {
  flex: 1;
  min-width: 0;
}

.query-text {
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.875rem;
  color: var(--db-text-body);
  display: block;
}

.query-meta {
  display: flex;
  align-items: center;
  gap: 1rem;
  font-size: 0.75rem;
  color: var(--db-darker-color);
}

.execution-time {
  font-weight: 600;
  padding: 0.125rem 0.5rem;
  border-radius: 4px;
}

.execution-time.fast { color: #10b981; background: var(--db-success-bg); }
.execution-time.normal { color: #3b82f6; background: var(--db-info-bg); }
.execution-time.slow { color: #f59e0b; background: var(--db-warning-bg); }
.execution-time.very-slow { color: #ef4444; background: var(--db-danger-bg); }

.query-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.query-actions button {
  width: 32px;
  height: 32px;
  border: 1px solid var(--db-border-gray);
  background: var(--db-surface);
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.2s ease;
}

.query-actions button:hover {
  background: var(--db-bg-soft);
  border-color: var(--db-border-light);
}

.btn-favorite.active {
  background: #fbbf24;
  border-color: #fbbf24;
  color: var(--db-on-accent);
}

.btn-execute:hover {
  background: #10b981;
  border-color: #10b981;
  color: var(--db-on-accent);
}

.btn-copy:hover {
  background: #3b82f6;
  border-color: #3b82f6;
  color: var(--db-on-accent);
}

.btn-delete:hover {
  background: #ef4444;
  border-color: #ef4444;
  color: var(--db-on-accent);
}

.query-details {
  border-top: 1px solid var(--db-border-gray);
  background: var(--db-bg-soft3);
}

.details-tabs {
  display: flex;
  border-bottom: 1px solid var(--db-border-gray);
}

.tab-btn {
  padding: 0.75rem 1.5rem;
  background: none;
  border: none;
  color: var(--db-darker-color);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
  border-bottom: 2px solid transparent;
}

.tab-btn:hover {
  color: var(--db-text-body);
}

.tab-btn.active {
  color: #667eea;
  border-bottom-color: #667eea;
  background: var(--db-surface);
}

.details-content {
  padding: 1.25rem;
}

.detail-panel {
  min-height: 100px;
}

.sql-editor {
  position: relative;
  /* 深色代码块：两个主题下都应保持深底（原为 --db-dark-color，暗色下会反转为亮块） */
  background: var(--db-code-bg);
  border-radius: 8px;
  padding: 1rem;
  overflow-x: auto;
}

.sql-editor pre {
  margin: 0;
  color: var(--db-border);
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.875rem;
  line-height: 1.5;
}

.btn-copy-sql {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  padding: 0.25rem 0.5rem;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 4px;
  color: var(--db-on-accent);
  font-size: 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-copy-sql:hover {
  background: rgba(255, 255, 255, 0.2);
}

.result-info {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 1rem;
  margin-bottom: 1.5rem;
}

.result-stat {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.stat-label {
  font-size: 0.875rem;
  color: var(--db-darker-color);
}

.stat-value {
  font-size: 1.125rem;
  font-weight: 600;
  color: var(--db-dark-color);
}

.result-preview {
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  overflow: hidden;
}

.preview-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.875rem;
}

.preview-table th {
  background: var(--db-light-color);
  padding: 0.75rem;
  text-align: left;
  font-weight: 600;
  color: var(--db-text-body);
  border-bottom: 1px solid var(--db-border-gray);
}

.preview-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--db-bg-soft);
}

.error-message {
  display: flex;
  align-items: flex-start;
  gap: 1rem;
  padding: 1rem;
  background: var(--db-danger-bg);
  border: 1px solid var(--db-danger-bg);
  border-radius: 8px;
  color: var(--db-danger-fg);
}

.error-message i {
  font-size: 1.25rem;
  color: #ef4444;
  margin-top: 0.125rem;
}

.error-content h4 {
  margin: 0 0 0.5rem 0;
  font-size: 1rem;
}

.error-content pre {
  margin: 0;
  background: var(--db-danger-bg);
  padding: 0.75rem;
  border-radius: 4px;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.875rem;
}

.execution-plan {
  background: var(--db-light-color);
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  padding: 1rem;
}

.execution-plan pre {
  margin: 0;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.875rem;
  color: var(--db-text-body);
}

/* 分页 */
.pagination {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 0.5rem;
  margin-top: 2rem;
  padding: 1rem;
  background: var(--db-light-color);
  border-radius: 8px;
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
  color: var(--db-darker-color);
}

/* 模态框 */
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
  max-width: 400px;
  box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1);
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
  color: var(--db-darker-color);
  padding: 0.25rem;
}

.modal-close:hover {
  color: var(--db-text-body);
}

.modal-body {
  padding: 1.5rem;
}

.modal-body p {
  margin: 0;
  color: var(--db-text-body);
  line-height: 1.5;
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
  background: #ef4444;
  border: none;
  color: var(--db-on-accent);
}

.btn-confirm:hover {
  background: #dc2626;
}

/* 响应式设计 */
@media (max-width: 768px) {
  .history-header {
    flex-direction: column;
    gap: 1rem;
    align-items: stretch;
  }
  
  .header-controls {
    flex-wrap: wrap;
  }
  
  .search-box input {
    width: 100%;
  }
  
  .stats-section {
    grid-template-columns: repeat(2, 1fr);
  }
  
  .quick-filters {
    justify-content: center;
  }
  
  .query-header {
    flex-direction: column;
    gap: 1rem;
    align-items: stretch;
  }
  
  .query-info {
    flex-direction: column;
    align-items: stretch;
    gap: 0.75rem;
  }
  
  .query-meta {
    justify-content: space-between;
  }
  
  .query-actions {
    justify-content: center;
  }
  
  .details-tabs {
    overflow-x: auto;
  }
  
  .tab-btn {
    flex-shrink: 0;
  }
}

@media (max-width: 480px) {
  .history-content {
    padding: 1rem;
  }
  
  .stats-section {
    grid-template-columns: 1fr;
  }
  
  .list-header {
    flex-direction: column;
    gap: 1rem;
    align-items: stretch;
  }
  
  .result-info {
    grid-template-columns: 1fr;
  }
}
</style>