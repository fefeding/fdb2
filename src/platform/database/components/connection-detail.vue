<template>
  <div class="connection-detail">
    <!-- 连接头部信息 -->
    <div class="connection-header">
      <div class="connection-info">
        <div class="connection-avatar">
          <div class="db-logo" :class="getDbLogoClass(connection?.type)">
            {{ getDbLogoText(connection?.type) }}
          </div>
        </div>
        <div class="connection-meta">
          <h4 class="connection-name">{{ connection?.name }}</h4>
          <div class="connection-type-info">
            <span class="db-type">{{ getDbTypeLabel(connection?.type) }}</span>
            <span class="connection-status" :class="connectionStatusClass">
              <div class="status-dot"></div>
              {{ connectionStatusText }}
            </span>
          </div>
        </div>
      </div>
      <div class="connection-actions">
        <button class="btn btn-sm btn-outline-info" @click="toggleDetails" :title="$t('connection.toggleDetails')">
          <i class="bi" :class="isDetailsExpanded ? 'bi-chevron-up' : 'bi-chevron-down'"></i> {{ $t('connection.details') }}
        </button>
        <button class="btn btn-sm btn-outline-primary" @click="testConnection">
          <i class="bi bi-wifi"></i>
        </button>
        <button class="btn btn-sm btn-outline-secondary" @click="editConnection">
          <i class="bi bi-pencil"></i> {{ $t('common.edit') }}
        </button>
        <button v-if="vscodeChat && connection?.id" class="btn btn-sm btn-outline-secondary" @click="addToChat" title="添加到 AI 对话">
          <i class="bi bi-chat-dots"></i> 添加到 AI 对话
        </button>
      </div>
    </div>

    <!-- 连接详情卡片 -->
    <div v-if="isDetailsExpanded" class="connection-details-panel">
      <div class="detail-card">
        <div class="card-body">
          <div class="row">
            <!-- 基本信息 -->
            <div class="col-md-6">
              <h6 class="section-title">
                <i class="bi bi-info-circle"></i>
                {{ $t('connection.basicInfo') }}
              </h6>
              <div class="info-grid">
                <div class="info-item">
                  <label class="info-label">{{ $t('connection.host') }}</label>
                  <div class="info-value">{{ connection?.host }}</div>
                </div>
                <div class="info-item" v-if="connection?._isProxy && connection?.options?.remoteUrl">
                  <label class="info-label">{{ $t('connection.remoteUrl') }}</label>
                  <div class="info-value">{{ connection?.options?.remoteUrl }}</div>
                </div>
                <div class="info-item" v-if="connection?._remoteError">
                  <label class="info-label">{{ $t('connection.connectionStatus') }}</label>
                  <div class="info-value" style="color: var(--db-danger-color)">{{ connection?._remoteError }}</div>
                </div>
                <div class="info-item">
                  <label class="info-label">{{ $t('connection.port') }}</label>
                  <div class="info-value">{{ connection?.port }}</div>
                </div>
                <div class="info-item">
                  <label class="info-label">{{ $t('connection.username') }}</label>
                  <div class="info-value">{{ connection?.username }}</div>
                </div>
                <div class="info-item">
                  <label class="info-label">{{ $t('connection.databaseType') }}</label>
                  <div class="info-value">
                    <span class="db-type-badge" :class="getDbLogoClass(connection?.type)">
                      {{ getDbTypeLabel(connection?.type) }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
            
            <!-- 连接统计 -->
            <div class="col-md-6">
              <h6 class="section-title">
                <i class="bi bi-bar-chart"></i>
                {{ $t('connection.connectionStats') }}
              </h6>
              <div class="stats-grid">
                <div class="stat-item">
                  <div class="stat-value">{{ connectionStats.databaseCount || 0 }}</div>
                  <div class="stat-label">{{ $t('connection.databaseCount') }}</div>
                </div>
                <div class="stat-item">
                  <div class="stat-value">{{ connectionStats.tableCount || 0 }}</div>
                  <div class="stat-label">{{ $t('connection.tableCount') }}</div>
                </div>
                <div class="stat-item">
                  <div class="stat-value">{{ formatFileSize(connectionStats.totalSize || 0) }}</div>
                  <div class="stat-label">{{ $t('connection.totalSize') }}</div>
                </div>
                <div class="stat-item">
                  <div class="stat-value">{{ connectionStats.lastConnected || $t('common.never') }}</div>
                  <div class="stat-label">{{ $t('connection.lastConnected') }}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 快速操作 -->
    <div class="quick-actions">
      <div class="actions-header">
        <h6 class="actions-title">
          <i class="bi bi-lightning"></i>
          {{ $t('connection.quickActions') }}
        </h6>
      </div>
      <div class="actions-grid">
        <button class="action-btn" @click="showCreateDatabaseModal">
          <div class="action-icon">
            <i class="bi bi-plus-circle"></i>
          </div>
          <div class="action-text">{{ $t('connection.createDatabase') }}</div>
        </button>
        <!-- <button class="action-btn" @click="refreshAll">
          <div class="action-icon">
            <i class="bi bi-arrow-clockwise"></i>
          </div>
          <div class="action-text">刷新所有数据库</div>
        </button> -->
        <!-- <button class="action-btn" @click="activeTab = 'sql'">
          <div class="action-icon">
            <i class="bi bi-terminal"></i>
          </div>
          <div class="action-text">SQL查询</div>
        </button> -->
        <button class="action-btn" :disabled="exportingSchema" @click="exportSchema">
          <div class="action-icon">
            <i v-if="exportingSchema" class="spinner-border spinner-border-sm"></i>
            <i v-else class="bi bi-download"></i>
          </div>
          <div class="action-text">{{ $t('connection.exportSchema') }}</div>
        </button>
        <button class="action-btn" @click="viewLogs">
          <div class="action-icon">
            <i class="bi bi-file-text"></i>
          </div>
          <div class="action-text">{{ $t('connection.viewLogs') }}</div>
        </button>
      </div>
    </div>

    <!-- 标签页 -->
    <div class="connection-tabs">
      <ul class="nav nav-tabs">
        <li class="nav-item">
          <button 
            class="nav-link" 
            :class="{ active: activeTab === 'databases' }"
            @click="activeTab = 'databases'"
          >
            <i class="bi bi-database-fill"></i> {{ $t('connection.databaseList') }}
            <span class="badge bg-primary ms-1">{{ databases.length }}</span>
          </button>
        </li>
        <li class="nav-item">
          <button 
            class="nav-link" 
            :class="{ active: activeTab === 'sql' }"
            @click="activeTab = 'sql'"
          >
            <i class="bi bi-terminal"></i> {{ $t('nav.sqlQuery') }}
          </button>
        </li>
      </ul>

      <div class="tab-content">
        <!-- 数据库列表标签页 -->
        <div v-show="activeTab === 'databases'" class="tab-panel">
          <div class="databases-section">
            <div class="section-header">
              <div class="db-search">
                <i class="bi bi-search"></i>
                <input
                  type="text"
                  class="db-search-input"
                  v-model="searchKeyword"
                  :placeholder="$t('connection.searchDatabase')"
                >
              </div>
              <button
                class="db-refresh-btn"
                @click="loadDatabases"
                :disabled="loadingDatabases"
                :title="$t('common.refresh')"
              >
                <span v-if="loadingDatabases" class="spinner-border spinner-border-sm"></span>
                <i v-else class="bi bi-arrow-clockwise"></i>
              </button>
            </div>
            
            <div class="databases-list">
              <div v-if="loadingDatabases" class="loading-state">
                <div class="spinner-border text-primary"></div>
                <span>{{ $t('connection.loadingDatabases') }}</span>
              </div>
              <div v-else-if="filteredDatabases.length === 0" class="empty-state">
                <i class="bi bi-database"></i>
                <p>{{ searchKeyword ? $t('connection.noMatchDatabase') : $t('connection.noDatabase') }}</p>
                <button class="btn btn-sm btn-primary" @click="showCreateDatabaseModal">
                  <i class="bi bi-plus"></i> {{ $t('connection.createDatabase') }}
                </button>
              </div>
              <div v-else class="databases-list-simple">
                <div 
                  v-for="database in filteredDatabases" 
                  :key="database.name" 
                  class="database-item"
                  @click="openDatabase(database)"
                >
                  <div class="database-item-icon">
                    <i class="bi bi-database"></i>
                  </div>
                  <div class="database-item-name">{{ database.name }}</div>
                  <div class="database-item-actions">
                    <button class="btn btn-sm btn-outline-secondary" @click.stop="activeTab = 'sql'">
                      <i class="bi bi-terminal"></i>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- SQL查询标签页 -->
        <div v-show="activeTab === 'sql'" class="tab-panel">
          <div class="sql-section">
            <div class="sql-header">
              <h6 class="sql-title">
                <i class="bi bi-terminal"></i>
                {{ $t('nav.sqlQuery') }}
              </h6>
              <div class="sql-db-info" v-if="props.connection">
                <span class="badge bg-info">{{ props.connection.name }}</span>
              </div>
            </div>
            <SqlQueryEditor
              :connection="props.connection"
              :database="''"
              :height="360"
              compact
            />
          </div>
        </div>
      </div>
    </div>

    <!-- 创建数据库模态框 -->
    <div v-if="showCreateDatabase" class="modal fade show d-block" style="background: rgba(0,0,0,0.5);">
      <div class="modal-dialog">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">{{ $t('connection.createDatabaseTitle') }}</h5>
            <button type="button" class="btn-close" @click="showCreateDatabase = false"></button>
          </div>
          <div class="modal-body">
            <form>
              <div class="mb-3">
                <label class="form-label">{{ $t('connection.databaseNameLabel') }} <span class="text-danger">*</span></label>
                <input type="text" class="form-control" v-model="newDatabase.name" :placeholder="$t('connection.enterDatabaseName')" required>
              </div>
              
              <!-- MySQL特定选项 -->
              <div v-if="connection?.type === 'mysql'">
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.charset') }}</label>
                  <select class="form-select" v-model="newDatabase.options.charset">
                    <option value="">{{ $t('common.default') }}</option>
                    <option value="utf8mb4">utf8mb4</option>
                    <option value="utf8">utf8</option>
                    <option value="latin1">latin1</option>
                  </select>
                </div>
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.collation') }}</label>
                  <select class="form-select" v-model="newDatabase.options.collation">
                    <option value="">{{ $t('common.default') }}</option>
                    <option value="utf8mb4_unicode_ci">utf8mb4_unicode_ci</option>
                    <option value="utf8mb4_general_ci">utf8mb4_general_ci</option>
                    <option value="utf8_unicode_ci">utf8_unicode_ci</option>
                  </select>
                </div>
              </div>

              <!-- PostgreSQL特定选项 -->
              <div v-if="connection?.type === 'postgres'">
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.owner') }}</label>
                  <input type="text" class="form-control" v-model="newDatabase.options.owner" :placeholder="$t('connection.databaseOwner')">
                </div>
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.template') }}</label>
                  <input type="text" class="form-control" v-model="newDatabase.options.template" :placeholder="$t('connection.templateDatabase')">
                </div>
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.encoding') }}</label>
                  <select class="form-select" v-model="newDatabase.options.encoding">
                    <option value="">{{ $t('common.default') }}</option>
                    <option value="UTF8">UTF8</option>
                    <option value="LATIN1">LATIN1</option>
                  </select>
                </div>
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.tablespace') }}</label>
                  <input type="text" class="form-control" v-model="newDatabase.options.tablespace" :placeholder="$t('connection.tablespace')">
                </div>
              </div>

              <!-- SQL Server特定选项 -->
              <div v-if="connection?.type === 'mssql'">
                <div class="mb-3">
                  <label class="form-label">{{ $t('connection.collation') }}</label>
                  <input type="text" class="form-control" v-model="newDatabase.options.collation" :placeholder="$t('connection.collation')">
                </div>
              </div>
            </form>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" @click="showCreateDatabase = false">{{ $t('common.cancel') }}</button>
            <button type="button" class="btn btn-primary" @click="createDatabase" :disabled="!newDatabase.name || creatingDatabase">
              <span v-if="creatingDatabase" class="spinner-border spinner-border-sm me-2"></span>
              {{ $t('common.create') }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 查看日志弹窗 -->
    <div v-if="showLogs" class="modal fade show d-block" style="background: rgba(0,0,0,0.5);">
      <div class="modal-dialog modal-lg">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">{{ $t('connection.logsTitle') }}</h5>
            <button type="button" class="btn-close" @click="showLogs = false"></button>
          </div>
          <div class="modal-body">
            <div v-if="loadingLogs" class="logs-state">
              <span class="spinner-border spinner-border-sm me-2"></span>
              {{ $t('common.loading') }}
            </div>
            <div v-else-if="!connectionLogs.length" class="logs-state">
              {{ $t('connection.logsEmpty') }}
            </div>
            <div v-else class="logs-table-wrap">
              <table class="table table-sm table-bordered mb-0">
                <thead>
                  <tr>
                    <th v-for="col in logColumns" :key="col">{{ col }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, i) in connectionLogs" :key="i">
                    <td v-for="col in logColumns" :key="col">{{ formatLogCell(row, col) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" @click="showLogs = false">
              {{ $t('common.close') }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { ConnectionEntity } from '@/typings/database';
import { useConnectionStore } from '@/stores/connection';
import SqlQueryEditor from './sql-query-editor.vue';
import { useI18n } from 'vue-i18n';
import { modal } from '@/utils/modal';
import { toast } from '@/utils/toast';
import { DatabaseService } from '@/service/database';
import { saveTextFile } from '@/utils/download';
import { vscodeAddToChat, vscodeIsChatAvailable } from '@/platform/vscode/chat';

const { t } = useI18n();
const vscodeChat = vscodeIsChatAvailable();

function addToChat() {
  if (props.connection?.id) vscodeAddToChat([{ connectionId: props.connection.id }]);
}

const router = useRouter();

const props = defineProps<{
  connection: ConnectionEntity | null;
}>();

const emit = defineEmits<{
  'test-connection': [connection: ConnectionEntity];
  'edit-connection': [connection: ConnectionEntity];
  'refresh-all': [connection: ConnectionEntity];
  'open-sql-query': [connection: ConnectionEntity];
  'export-schema': [connection: ConnectionEntity];
  'view-logs': [connection: ConnectionEntity];
  'create-database': [];
  'open-database': [connection: ConnectionEntity, database: string];
}>();

// 初始化连接 store
const connectionStore = useConnectionStore();
const databaseService = new DatabaseService();

// 连接统计信息
const connectionStats = ref({
  databaseCount: 0,
  tableCount: 0,
  totalSize: 0,
  lastConnected: null as string | null
});

// 连接状态: 'unknown' | 'connected' | 'disconnected' | 'testing'
const connectionStatus = ref<'unknown' | 'connected' | 'disconnected' | 'testing'>('unknown');

// 搜索关键字
const searchKeyword = ref('');

// 折叠状态
const isDetailsExpanded = ref(false);

// 切换折叠状态
function toggleDetails() {
  isDetailsExpanded.value = !isDetailsExpanded.value;
}

// 导出架构 / 查看日志
const exportingSchema = ref(false);
const showLogs = ref(false);
const loadingLogs = ref(false);
const connectionLogs = ref<any[]>([]);
/** 日志列：由首条记录推导，兼容各方言返回的不同字段 */
const logColumns = computed(() => {
  const first = connectionLogs.value.find((l) => l && typeof l === 'object');
  return first ? Object.keys(first) : ['message'];
});

// 创建数据库相关
const showCreateDatabase = ref(false);
const creatingDatabase = ref(false);
const newDatabase = ref({
  name: '',
  options: {
    charset: '',
    collation: '',
    owner: '',
    template: '',
    encoding: '',
    tablespace: ''
  }
});

// 标签页状态
const activeTab = ref('databases');

// 监听连接变化
watch(() => props.connection, (newConnection) => {
  connectionStore.setCurrentConnection(newConnection);
  if (newConnection) {
    loadConnectionStats();
    // 重置连接状态为未知
    connectionStatus.value = 'unknown';
    // 自动测试连接
    testConnection();
  }
}, { immediate: true });

// 生命周期
onMounted(() => {
  if (props.connection) {
    loadConnectionStats();
  }
});

// 数据库列表（从 store 获取）
const databases = computed(() => connectionStore.databases);
const loadingDatabases = computed(() => connectionStore.isLoadingDatabases);

// 连接状态的显示类和文本
const connectionStatusClass = computed(() => {
  switch (connectionStatus.value) {
    case 'connected':
      return 'status-online';
    case 'disconnected':
      return 'status-offline';
    case 'testing':
      return 'status-testing';
    default:
      return 'status-offline';
  }
});

const connectionStatusText = computed(() => {
  switch (connectionStatus.value) {
    case 'connected':
      return t('connection.connected');
    case 'disconnected':
      return t('connection.disconnected');
    case 'testing':
      return t('connection.testing');
    default:
      return t('common.unknown');
  }
});

// 方法
function loadConnectionStats() {
  // 模拟加载连接统计信息
  connectionStats.value = {
    databaseCount: connectionStore.databaseCount,
    tableCount: connectionStore.tableCount,
    totalSize: 1024 * 1024 * 512, // 512MB
    lastConnected: t('connection.hoursAgo', { n: 2 })
  };
}

function loadDatabases() {
  connectionStore.loadDatabases();
}

const filteredDatabases = computed(() => {
  if (!searchKeyword.value) {
    return databases.value;
  }
  const keyword = searchKeyword.value.toLowerCase();
  return databases.value.filter(db => 
    db.name.toLowerCase().includes(keyword)
  );
});

function openDatabase(database: any) {
  if (props.connection) {
    emit('open-database', props.connection, database.name);
    router.push({
      path: `/database/explorer`,
      query: { connectionId: props.connection.id, database: database.name }
    });
  }
}

async function testConnection() {
  if (!props.connection) return;
  
  connectionStatus.value = 'testing';
  
  try {
    const isConnected = await connectionStore.testConnection(props.connection);    
    connectionStatus.value = isConnected ? 'connected' : 'disconnected';
  } catch (error) {
    console.error('连接测试失败:', error);
    connectionStatus.value = 'disconnected';
  }
}

function editConnection() {
  if (props.connection) {
    emit('edit-connection', props.connection);
  }
}

function refreshAll() {
  if (props.connection) {
    emit('refresh-all', props.connection);
  }
}

/**
 * 导出架构：连接维度没有「当前库」，逐库调用后端 exportSchema 后拼成一份完整 DDL。
 * 后端已按方言实现（MySQL/PG/SQLite/MSSQL/Oracle/ClickHouse/CockroachDB/SAP/Mongo）。
 */
async function exportSchema() {
  if (!props.connection || exportingSchema.value) return;
  const conn = props.connection;
  // ConnectionEntity.id 是可选字段，这里收窄后再用
  const connId = conn.id;
  if (!connId) return;

  if (!databases.value.length) {
    await connectionStore.loadDatabases();
  }
  const names = databases.value.map((d: any) => d.name).filter(Boolean);
  if (!names.length) {
    await modal.warning(t('connection.schemaExportNoDatabase'));
    return;
  }

  exportingSchema.value = true;
  try {
    const parts: string[] = [
      `-- ${conn.name} 架构导出`,
      `-- 时间: ${new Date().toISOString()}`,
      `-- 数据库数: ${names.length}`,
      ''
    ];
    for (const db of names) {
      const res: any = await databaseService.exportSchema(connId, db);
      const schema = String(res?.schema || '').trim();
      parts.push(`-- ==================== ${db} ====================`);
      parts.push(schema || `-- (${db} 无表或导出为空)`);
      parts.push('');
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const result = await saveTextFile(`${conn.name}-schema-${stamp}.sql`, parts.join('\n'), {
      SQL: ['sql']
    });
    // 用户在保存对话框里取消，不再提示成功
    if (result.cancelled) return;

    await modal.success(
      t('connection.schemaExported', {
        count: names.length,
        path: result.path ? `\n${result.path}` : ''
      })
    );
  } catch (error: any) {
    await modal.error(error?.message || t('connection.schemaExportFailed'));
  } finally {
    exportingSchema.value = false;
  }
}

/** 查看日志：拉取最近记录后在本组件的弹窗里展示 */
async function viewLogs() {
  const connId = props.connection?.id;
  if (!connId) return;
  showLogs.value = true;
  loadingLogs.value = true;
  connectionLogs.value = [];
  try {
    const res: any = await databaseService.viewLogs(connId, undefined, 100);
    connectionLogs.value = Array.isArray(res?.logs) ? res.logs : [];
  } catch (error: any) {
    await modal.error(error?.message || t('connection.logsLoadFailed'));
  } finally {
    loadingLogs.value = false;
  }
}

/** 日志单元格：对象/数组序列化，避免表格里出现 [object Object] */
function formatLogCell(row: any, key: string): string {
  const v = row?.[key];
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function showCreateDatabaseModal() {
  emit('create-database');
  showCreateDatabase.value = true;
}

async function createDatabase() {
  if (!newDatabase.value.name) {
    modal.warning(t('connection.enterDbNameRequired'));
    return;
  }
  
  if (props.connection) {
    creatingDatabase.value = true;
    try {
      await connectionStore.createDatabase(newDatabase.value.name);
      toast.success(t('connection.databaseCreateSuccess'));
      showCreateDatabase.value = false;
      // 重置表单
      newDatabase.value = {
        name: '',
        options: {
          charset: '',
          collation: '',
          owner: '',
          template: '',
          encoding: '',
          tablespace: ''
        }
      };
      // 刷新数据库列表
      await loadDatabases();
      // 通知父组件刷新数据库缓存
      emit('create-database');
    } catch (error: any) {
      modal.error(error.message || t('connection.databaseCreateFailed'));
    } finally {
      creatingDatabase.value = false;
    }
  }
}

// 格式化文件大小
function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// 格式化日期时间
function formatDate(dateString: string): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  return date.toLocaleString();
}

// 获取数据库类型标签
function getDbTypeLabel(type?: string): string {
  const typeMap: Record<string, string> = {
    mysql: 'MySQL',
    postgres: 'PostgreSQL',
    mssql: 'SQL Server',
    sqlite: 'SQLite',
    oracle: 'Oracle',
    remote: t('connection.typeRemote')
  };
  return typeMap[type || ''] || 'Unknown';
}

// 获取数据库Logo类名
function getDbLogoClass(type?: string): string {
  return `db-${type || ''}`;
}

// 获取数据库Logo文本
function getDbLogoText(type?: string): string {
  const textMap: Record<string, string> = {
    mysql: 'MY',
    postgres: 'PG',
    mssql: 'MS',
    sqlite: 'SQ',
    oracle: 'OR',
    remote: 'R'
  };
  return textMap[type || ''] || 'DB';
}
</script>

<style scoped>
.connection-detail {
  padding: 10px;
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 10px;
}

.connection-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0;
  padding: 8px 12px;
  background-color: var(--db-bg-soft2);
  border-radius: 6px;
  border: 1px solid var(--db-border);
}

.connection-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.connection-avatar {
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background-color: var(--db-border);
  border: 1px solid var(--db-border);
  flex-shrink: 0;
}

.db-logo {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--db-gray-dark);
}

.db-mysql {
  background-color: #4CAF50;
  color: var(--db-on-accent);
}

.db-postgres {
  background-color: #336791;
  color: var(--db-on-accent);
}

.db-mssql {
  background-color: #0078d4;
  color: var(--db-on-accent);
}

.db-sqlite {
  background-color: #003B57;
  color: var(--db-on-accent);
}

.db-oracle {
  background-color: #F80000;
  color: var(--db-on-accent);
}

.connection-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.connection-name {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.connection-type-info {
  display: flex;
  align-items: center;
  gap: 8px;
}

.db-type {
  padding: 1px 7px;
  border-radius: 999px;
  background-color: var(--db-primary-bg);
  font-size: 11px;
  font-weight: 500;
  color: var(--db-primary-color);
}

.connection-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--db-text-muted);
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: var(--db-gray-dark);
}

.status-online .status-dot {
  background-color: #28a745;
}

.status-offline .status-dot {
  background-color: #dc3545;
}

.status-testing .status-dot {
  background-color: #ffc107;
  animation: pulse 1s infinite;
}

@keyframes pulse {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}

.connection-actions {
  display: flex;
  gap: 8px;
}

.connection-details-panel {
  margin-bottom: 0;
  animation: fadeIn 0.3s ease;
}

.section-title {
  margin: 0 0 10px 0;
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--db-dark-color);
  padding-bottom: 6px;
  border-bottom: 1px solid var(--db-border);
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.detail-card {
  border: 1px solid var(--db-border);
  border-radius: 6px;
  overflow: hidden;
}

.card-header {
  padding: 10px;
  background-color: var(--db-bg-soft);
  border-bottom: 1px solid var(--db-border);
}

.card-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.card-body {
  padding: 10px;
}

.info-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
  margin-bottom: 0;
}

.info-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  background-color: var(--db-bg-soft);
  border-radius: 4px;
  transition: background-color 0.15s ease;
  border: 1px solid var(--db-border);
}

.info-item:hover {
  background-color: var(--db-bg-soft2);
}

.info-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--db-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.info-value {
  font-size: 12px;
  font-weight: 500;
  color: var(--db-dark-color);
}

.db-type-badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
  gap: 8px;
}

.stat-item {
  text-align: left;
  padding: 8px;
  background-color: var(--db-bg-soft);
  border-radius: 4px;
  transition: background-color 0.15s ease;
  border: 1px solid var(--db-border);
}

.stat-item:hover {
  background-color: var(--db-bg-soft2);
}

.stat-value {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--db-dark-color);
}

.stat-label {
  font-size: 11px;
  color: var(--db-text-muted);
  margin-top: 2px;
}

.quick-actions {
  margin-bottom: 0;
  padding: 10px 12px;
  background-color: var(--db-bg-soft2);
  border-radius: 6px;
  border: 1px solid var(--db-border);
}

.actions-header {
  margin-bottom: 8px;
}

.actions-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.actions-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 6px;
}

.action-btn {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  padding: 6px 10px;
  background-color: var(--db-bg-soft);
  border: 1px solid var(--db-border);
  border-radius: 4px;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
  color: var(--db-text-body);
}

.action-btn:hover {
  background-color: var(--db-bg-soft2);
  border-color: var(--db-primary-color);
}

.action-icon {
  font-size: 14px;
  color: var(--db-primary-color);
}

.action-text {
  font-size: 12px;
  font-weight: 500;
  color: var(--db-text-body);
}

.connection-tabs {
  border: 1px solid var(--db-border);
  border-radius: 6px;
  flex: 1;
  display: flex;
  flex-direction: column;
  /* flex 子项默认 min-height:auto 会拒绝收缩，内容撑破后被外层
     overflow:hidden 裁掉且不出现滚动条，必须显式允许收缩 */
  min-height: 0;
}

.nav-tabs {
  border-bottom: 1px solid var(--db-border);
  background-color: var(--db-gray-light);
  padding: 0 4px;
  gap: 0;
}

.nav-link {
  border: none;
  border-radius: 0;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 500;
  transition: color 0.15s ease, background-color 0.15s ease;
  color: var(--db-text-muted);
}

.nav-link:hover {
  background-color: var(--db-bg-soft);
  color: var(--db-dark-color);
}

.nav-link.active {
  background-color: transparent;
  color: var(--db-primary-color);
  border-bottom: 2px solid var(--db-primary-color);
}

.tab-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
}

.tab-panel {
  padding: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
}

.databases-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  overflow: hidden;
  min-height: 0;
}

.section-header {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
}

.db-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--db-border-light);
  border-radius: 4px;
  background: var(--db-bg-soft);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.db-search:focus-within {
  border-color: var(--db-primary-color);
  box-shadow: 0 0 0 2px rgba(102, 126, 234, 0.15);
}

.db-search > i {
  font-size: 12px;
  color: var(--db-gray-dark);
  flex-shrink: 0;
}

.db-search-input {
  border: none;
  outline: none;
  background: transparent;
  color: var(--db-dark-color);
  font-size: 12px;
  line-height: 1;
  width: 150px;
  padding: 0;
}

.db-search-input::placeholder {
  color: var(--db-gray-dark);
  opacity: 0.8;
}

.db-refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--db-border-light);
  border-radius: 4px;
  background: transparent;
  color: var(--db-text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.db-refresh-btn:hover:not(:disabled) {
  color: var(--db-primary-color);
  border-color: var(--db-primary-color);
  background: var(--db-primary-bg);
}

.db-refresh-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.databases-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 8px;
}

.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 28px 16px;
  gap: 10px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 28px 16px;
  gap: 10px;
  text-align: center;
}

.empty-state i {
  font-size: 28px;
  color: var(--db-text-faint);
}

.empty-state p {
  margin: 0;
  color: var(--db-text-muted);
  font-size: 12px;
}

.databases-list-simple {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 6px;
}

.database-item {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--db-border);
  border-radius: 4px;
  background: var(--db-bg-soft);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
  text-align: left;
}

.database-item:hover {
  background: var(--db-bg-soft2);
  border-color: var(--db-primary-color);
}

.database-item-icon {
  font-size: 12px;
  color: var(--db-primary-color);
  flex-shrink: 0;
}

.database-item-name {
  flex: 1;
  font-size: 12px;
  font-weight: 500;
  color: var(--db-dark-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.database-item-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
  opacity: 0.55;
  transition: opacity 0.15s ease;
}

.database-item:hover .database-item-actions {
  opacity: 1;
}

.database-item-actions .btn {
  padding: 1px 5px;
  font-size: 12px;
  line-height: 1.3;
  border: none;
  background: transparent;
  color: var(--db-darker-color);
}

.database-item-actions .btn:hover {
  color: var(--db-primary-color);
  background: var(--db-bg-soft2);
}

.sql-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
  flex: 1;
  overflow: hidden;
  min-height: 0;
}

.sql-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.sql-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.sql-db-info {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* 响应式设计 */
@media (max-width: 768px) {
  .connection-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
  }
  
  .connection-actions {
    align-self: flex-end;
  }
  
  .connection-cards {
    grid-template-columns: 1fr;
  }
  
  .info-grid {
    grid-template-columns: 1fr;
  }
  
  .stats-grid {
    grid-template-columns: repeat(2, 1fr);
  }
  
  .actions-grid {
    grid-template-columns: repeat(2, 1fr);
  }
  
  .databases-list-simple {
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 6px;
  }
  
  .database-item {
    padding: 6px 8px;
  }
  
  .database-item-icon {
    font-size: 14px;
  }
  
  .database-item-name {
    font-size: 12px;
  }
  
  .nav-link {
    padding: 10px 16px;
    font-size: 13px;
  }
}

/* 日志弹窗 */
.logs-state {
  padding: 24px;
  text-align: center;
  color: var(--db-text-muted);
}

.logs-table-wrap {
  max-height: 60vh;
  overflow: auto;
}

.logs-table-wrap td {
  max-width: 320px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
}
</style>

