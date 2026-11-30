<template>
  <div class="database-explorer">
    <div class="explorer-layout">
      <!-- 左侧树形菜单 -->
      <div class="explorer-sidebar">
        <div class="sidebar-header">
          <h5 class="sidebar-title">
            <i class="bi bi-diagram-3"></i>
            {{ $t('explorer.title') }}
          </h5>
          <div class="sidebar-actions">
            <button class="btn btn-sm btn-outline-primary" @click="refreshAll" :title="$t('explorer.refreshAll')">
              <i class="bi bi-arrow-clockwise"></i>
            </button>
            <button class="btn btn-sm btn-outline-success" @click="showAddConnectionModal" :title="$t('explorer.addConnection')">
              <i class="bi bi-plus"></i>
            </button>
            <button
              class="btn btn-sm btn-outline-secondary"
              @click="showImportExport = true"
              :disabled="!selectedConnection"
              title="数据导入 / 导出"
            >
              <i class="bi bi-arrow-left-right"></i>
            </button>
          </div>
        </div>
        
        <div class="sidebar-content">
          <!-- 连接树 -->
          <div class="tree-container">
            <div 
              v-for="connection in connections" 
              :key="connection.id" 
              class="tree-node connection-node"
              :class="{ 'selected': selectedConnection?.id === connection.id && !selectedDatabase && !selectedTable }"
            >
              <!-- 连接节点 -->
              <div class="node-content connection-content">
                <div class="node-expand" @click="toggleConnection(connection)">
                  <i class="bi bi-chevron-right" :class="{ 'expanded': expandedConnections.has(connection.id) }"></i>
                </div>
                <div class="node-main" @click="selectConnection(connection)">
                  <div class="node-icon">
                    <div class="db-logo" :class="getDbLogoClass(connection.type)">
                      {{ getDbLogoText(connection.type) }}
                    </div>
                  </div>
                  <div class="node-label">
                    <span class="connection-name">{{ connection.name }}</span>
                    <span class="connection-type">{{ getDbTypeLabel(connection.type) }}</span>
                  </div>
                </div>
                <div class="node-actions">
                  <button 
                    class="btn btn-sm btn-icon" 
                    @click.stop="refreshConnection(connection)"
                    :title="$t('connection.refreshConnection')"
                  >
                    <i class="bi bi-arrow-clockwise"></i>
                  </button>
                  <button 
                    class="btn btn-sm btn-icon" 
                    @click.stop="editConnection(connection)"
                    :title="$t('connection.editConnectionTitle')"
                  >
                    <i class="bi bi-pencil"></i>
                  </button>
                  <button 
                    class="btn btn-sm btn-icon" 
                    @click.stop="testConnection(connection)"
                    :title="$t('connection.testConnection')"
                  >
                    <i class="bi bi-wifi"></i>
                  </button>
                  <button 
                    class="btn btn-sm btn-icon btn-icon-danger" 
                    @click.stop="deleteConnection(connection)"
                    :title="$t('connection.deleteConnection')"
                  >
                    <i class="bi bi-trash"></i>
                  </button>
                </div>
                <div class="node-spinner" v-if="loadingConnections.has(connection.id)">
                  <div class="spinner-border spinner-border-sm"></div>
                </div>
              </div>
              
              <!-- 数据库子节点 -->
              <div v-if="expandedConnections.has(connection.id)" class="tree-children">
                <div 
                  v-for="database in getDatabasesForConnection(connection.id)"
                  :key="`${connection.id}-${database}`"
                  class="tree-node database-node"
                  :class="{ 'selected': selectedDatabase === database && selectedConnection?.id === connection.id && !selectedTable }"
                >
                  <!-- 数据库节点 -->
                  <div class="node-content database-content">
                    <div class="node-expand" @click="toggleDatabase(connection, database)">
                      <i class="bi bi-chevron-right" :class="{ 'expanded': expandedDatabases.has(`${connection.id}-${database}`) }"></i>
                    </div>
                    <div class="node-main" @click="selectDatabase(connection, database)">
                      <div class="node-icon">
                        <i class="bi bi-database"></i>
                      </div>
                      <div class="node-label">
                        <span class="database-name">{{ database }}</span>
                      </div>
                    </div>
                    <div class="node-actions">
                      <button 
                        class="btn btn-sm btn-icon" 
                        @click.stop="refreshDatabase(connection, database)"
                        :title="$t('explorer.refreshDatabase')"
                      >
                        <i class="bi bi-arrow-clockwise"></i>
                      </button>
                      <button 
                        class="btn btn-sm btn-icon btn-icon-danger" 
                        @click.stop="deleteDatabase(connection, database)"
                        :title="$t('explorer.deleteDatabase')"
                      >
                        <i class="bi bi-trash"></i>
                      </button>
                    </div>
                    <div class="node-spinner" v-if="loadingDatabases.has(`${connection.id}-${database}`)">
                      <div class="spinner-border spinner-border-sm"></div>
                    </div>
                  </div>
                  
                  <!-- 表子节点 -->
                  <div v-if="expandedDatabases.has(`${connection.id}-${database}`)" class="tree-children">
                    <div 
                      v-for="table in getTablesForDatabase(connection.id, database)"
                      :key="`${connection.id}-${database}-${table.name}`"
                      class="tree-node table-node"
                      :class="{ 'selected': selectedTable?.name === table.name && selectedDatabase === database && selectedConnection?.id === connection.id }"
                    >
                      <!-- 表节点 -->
                      <div class="node-content table-content">
                        <div class="node-icon">
                          <i :class="isDocDb(connection) ? 'bi bi-collection' : 'bi bi-table'"></i>
                        </div>
                        <div class="node-main" @click="selectTable(connection, database, table)">
                          <div class="node-label">
                            <span class="table-name">{{ table.name }}</span>
                            <span class="table-info" v-if="table.rowCount !== undefined">{{ formatNumber(table.rowCount) }} {{ isDocDb(connection) ? $t('explorer.docsSuffix') : $t('explorer.rowsSuffix') }}</span>
                          </div>
                        </div>
                        <div class="node-actions">
                          <button 
                            class="btn btn-sm btn-icon" 
                            @click.stop="refreshTable(connection, database, table)"
                            :title="$t('explorer.refreshTable')"
                          >
                            <i class="bi bi-arrow-clockwise"></i>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          
          <!-- 空状态 -->
          <div v-if="connections.length === 0" class="empty-state">
            <div class="empty-icon">
              <i class="bi bi-inbox"></i>
            </div>
            <div class="empty-text">
              <p>{{ $t('connection.noConnectionYet') }}</p>
              <button class="btn btn-primary btn-sm" @click="showAddConnectionModal">
                <i class="bi bi-plus"></i> {{ $t('explorer.addConnection') }}
              </button>
            </div>
          </div>
        </div>        
      </div>

      <!-- 右侧内容区域 -->
      <div class="explorer-main">
        <!-- 连接详情组件 -->
        <ConnectionDetail 
          v-if="selectedConnection && !selectedDatabase && !selectedTable"
          :connection="selectedConnection"
          @test-connection="handleTestConnection"
          @edit-connection="handleEditConnection"
          @refresh-all="handleRefreshAll"
          @create-database="handleCreateDatabase"
        />

        <!-- 数据库详情组件 -->
        <DatabaseDetail 
          v-else-if="selectedConnection && selectedDatabase && !selectedTable"
          :connection="selectedConnection"
          :database="selectedDatabase"
          :tables="getTablesForDatabase(selectedConnection.id||'', selectedDatabase)"
          :database-info="databaseInfo"
          :loading="loadingDatabases.has(`${selectedConnection.id}-${selectedDatabase}`)"
          :initial-tab="route.query.tool === 'backup' ? 'tools' : undefined"
          @select-table="selectTable"
          @refresh-database="handleRefreshDatabase"
          @execute-sql="handleExecuteSql"
          @navigate-connection="goToConnection"
        />

        <!-- 表详情组件 -->
        <TableDetail 
          v-else-if="selectedConnection && selectedDatabase && selectedTable"
          :connection="selectedConnection"
          :database="selectedDatabase"
          :table="selectedTable"
          :table-data="tableData"
          :table-structure="tableStructure"
          :loading="isGlobalLoading"
          :total="totalRecords"
          :sql-result="sqlResult"
          :sql-executing="sqlExecuting"
          @refresh-data="refreshTableData"
          @refresh-database="handleRefreshDatabase"
          @refresh-structure="handleRefreshStructure"
          @truncate-table="handleTruncateTable"
          @execute-sql="handleExecuteSql"
          @navigate-connection="goToConnection"
          @navigate-database="goToDatabase"
        />

        <!-- 默认空状态 -->
        <div v-else class="default-state">
          <div class="default-content">
            <div class="default-icon">
              <i class="bi bi-diagram-3"></i>
            </div>
            <h5>{{ $t('explorer.defaultTitle') }}</h5>
            <p>{{ $t('explorer.defaultDesc') }}</p>
          </div>
        </div>
      </div>
    </div>

    <!-- 全局Loading -->
    <!-- <Loading :isLoading="isGlobalLoading" :message="loadingMessage" /> -->
    
    <!-- 连接编辑器 -->
    <ConnectionEditor ref="connectionEditorRef" @saved="onConnectionSaved" />

    <!-- 数据导入 / 导出（从侧边栏入口打开） -->
    <div v-if="showImportExport" class="imex-backdrop" @click.self="showImportExport = false">
      <div class="imex-dialog">
        <button class="imex-close" title="关闭" @click="showImportExport = false">×</button>
        <DataImportExport :initial-connection-id="selectedConnection?.id || ''" />
      </div>
    </div>

    <!-- Toast -->
    <Toast ref="toastRef" />
  </div>
</template>

<script lang="ts" setup>
import { ref, onMounted, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { ConnectionService, DatabaseService } from '@/service/database';
import type { ConnectionEntity, TableEntity } from '@/typings/database';
import ConnectionEditor from '@/components/connection-editor/index.vue';
import Toast from '@/components/toast/toast.vue';
import Loading from '@/components/loading/index.vue';
import ConnectionDetail from './components/connection-detail.vue';
import DatabaseDetail from './components/database-detail.vue';
import TableDetail from './components/table-detail.vue';
import DataImportExport from './components/data-import-export.vue';
import { pickTables } from './utils/table';
import { isDocumentDb } from '@/typings/database-types';
import { modal } from '@/utils/modal';

// 文档型（MongoDB）连接：树里用集合/文档术语与图标
function isDocDb(connection: any): boolean {
  return isDocumentDb(connection?.type);
}

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const connectionService = new ConnectionService();
const databaseService = new DatabaseService();

// 响应式数据
const connections = ref<ConnectionEntity[]>([]);
const selectedConnection = ref<ConnectionEntity | null>(null);
const selectedDatabase = ref<string>('');
const selectedTable = ref<TableEntity | null>(null);
// 批量导入 / 导出弹窗
const showImportExport = ref(false);

// 树形展开状态
const expandedConnections = ref(new Set<string>());
const expandedDatabases = ref(new Set<string>());

// 加载状态
const loadingDatabases = ref(new Set<string>());
const loadingTables = ref(new Set<string>());
const loadingConnections = ref(new Set<string>());

// 数据缓存
const databaseCache = ref<Map<string, string[]>>(new Map());
const tableCache = ref<Map<string, TableEntity[]>>(new Map());
const databaseInfoCache = ref<Map<string, any>>(new Map());
// 进行中的表列表请求（key 同 tableCache），用于并发调用去重
const inflightTables = new Map<string, Promise<void>>();

// 标签页状态
const activeTab = ref('overview');
const activeTableTab = ref('data');

// 表数据相关
const tableData = ref<any[]>([]);
const tableStructure = ref<any>(null);
const tableColumns = ref<any[]>([]);
const tableDataSearch = ref('');
const currentPage = ref(1);
const pageSize = ref(50);
const totalRecords = ref(0);

// SQL执行结果
const sqlResult = ref<any>(null);
const sqlExecuting = ref(false);

// 全局Loading状态
const isGlobalLoading = ref(false);
const loadingMessage = ref('');

// 组件引用
const connectionEditorRef = ref();
const toastRef = ref();

// 计算属性
const databaseInfo = computed(() => {
  if (!selectedConnection.value || !selectedDatabase.value) return null;
  return databaseInfoCache.value.get(`${selectedConnection.value.id}-${selectedDatabase.value}`);
});

const paginatedTableData = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  const end = start + pageSize.value;
  return tableData.value.slice(start, end);
});

const totalPages = computed(() => {
  return Math.ceil(tableData.value.length / pageSize.value);
});

// 生命周期
onMounted(() => {
  loadConnections().then(() => {
    // 加载连接后处理 URL query 参数
    handleRouteQuery();
  });
});

// 标志位，用于区分是用户操作还是 URL 变化
let isUpdatingFromUrl = false;

// 处理 URL query 参数
function handleRouteQuery() {
  const connectionId = route.query.connectionId as string;
  const database = route.query.database as string;
  const tableName = route.query.table as string;

  if (connectionId) {
    // 查找对应的连接
    const connection = connections.value.find(conn => conn.id === connectionId);
    if (connection) {
      // 设置标志位，避免触发 URL 更新
      isUpdatingFromUrl = true;

      // 选择连接
      selectedConnection.value = connection;
      selectedDatabase.value = '';
      selectedTable.value = null;
      activeTab.value = 'overview';

      // 展开连接节点并加载数据库
      if (!expandedConnections.value.has(connectionId)) {
        expandedConnections.value.add(connectionId);
        loadDatabasesForConnection(connection);
      }

      // 如果提供了数据库参数，选择数据库
      if (database) {
        setTimeout(async () => {
          selectedDatabase.value = database;
          selectedTable.value = null;
          activeTab.value = 'tables';

          // 展开数据库节点
          const dbKey = `${connectionId}-${database}`;
          expandedDatabases.value.add(dbKey);
          loadDatabaseInfo(connection, database);

          // 带 table 参数时（VSCode 侧栏树点表走的就是这条路径）必须等表列表
          // 真正落到缓存后再按名字选中，否则读到空列表、停在数据库详情页
          await loadTablesForDatabase(connection, database, true);
          // 走 getTablesForDatabase 而非直接读缓存：视图不在树里，不能按表选中
          const t = tableName
            ? getTablesForDatabase(connectionId, database).find((x: any) => x.name === tableName)
            : undefined;
          if (t) {
            selectTable(connection, database, t);
          }
          isUpdatingFromUrl = false;
        }, 100);
      } else {
        // 重置标志位
        isUpdatingFromUrl = false;
      }
    }
  }
}

// 监听 route.query 变化
watch(() => route.query, () => {
  // 当 query 参数变化时，重新处理
  handleRouteQuery();
}, { deep: true });

// 方法
async function loadConnections() {
  try {
    const response = await connectionService.getAllConnections();
    connections.value = (response as any)?.data || [];
  } catch (error) {
    console.error('加载连接失败:', error);
    modal.error(error.msg || error.message || t('explorer.loadConnectionsFailed'), {
      operation: 'LOAD_CONNECTIONS',
      stack: error.stack
    });
  }
}

function toggleConnection(connection: ConnectionEntity) {
  const connectionId = connection.id || '';
  if (expandedConnections.value.has(connectionId)) {
    expandedConnections.value.delete(connectionId);
  } else {
    expandedConnections.value.add(connectionId);
    loadDatabasesForConnection(connection);
  }
}

function selectConnection(connection: ConnectionEntity) {
  selectedConnection.value = connection;
  selectedDatabase.value = '';
  selectedTable.value = null;
  activeTab.value = 'overview';

  // 如果不是从 URL 更新触发的，才更新 URL 参数
  if (!isUpdatingFromUrl) {
    // 更新 URL 参数，只保留 connectionId，移除 database
    // 检查当前 URL 参数是否已经匹配，避免重复更新
    const currentConnectionId = route.query.connectionId as string;
    const currentDatabase = route.query.database as string;
    
    if (currentConnectionId !== connection.id || currentDatabase !== undefined) {
      router.push({
        query: {
          connectionId: connection.id
        }
      });
    }
  }
}

async function loadDatabasesForConnection(connection: ConnectionEntity, forceRefresh = false) {
  // 远程代理配置本身不是真实连接，无需加载数据库（其下的具体连接由远程暴露）
  if (connection._isProxy) return;

  const cacheKey = connection.id || '';
  
  // 检查缓存
  if (!forceRefresh && databaseCache.value.has(cacheKey)) {
    return;
  }
  
  if (!loadingConnections.value.has(cacheKey)) {
    loadingConnections.value.add(cacheKey);
  }
  
  try {
    const databases = await databaseService.getDatabases(cacheKey);
    
    // 使用新的 Map 实例来触发响应式更新
    const newCache = new Map(databaseCache.value);
    newCache.set(cacheKey, (databases as any)?.data || []);
    databaseCache.value = newCache;
  } catch (error) {
    console.error('加载数据库失败:', error);
    
    modal.error(error.msg || error.message || t('explorer.loadDatabasesFailed'), {
      operation: 'LOAD_DATABASES',
      connectionId: connection.id,
      stack: error.stack
    });
    
    const newCache = new Map(databaseCache.value);
    newCache.set(cacheKey, []);
    databaseCache.value = newCache;
  } finally {
    loadingConnections.value.delete(cacheKey);
  }
}

function toggleDatabase(connection: ConnectionEntity, database: string) {
  const dbKey = `${connection.id}-${database}`;
  if (expandedDatabases.value.has(dbKey)) {
    expandedDatabases.value.delete(dbKey);
  } else {
    expandedDatabases.value.add(dbKey);
    loadDatabaseInfo(connection, database);
    //loadTablesForDatabase(connection, database);
  }
}

function selectDatabase(connection: ConnectionEntity, database: string) {
  selectedConnection.value = connection;
  selectedDatabase.value = database;
  selectedTable.value = null;
  activeTab.value = 'tables';

  // 如果不是从 URL 更新触发的，才更新 URL 参数
  if (!isUpdatingFromUrl) {
    // 更新 URL 参数，同时包含 connectionId 和 database
    // 检查当前 URL 参数是否已经匹配，避免重复更新
    const currentConnectionId = route.query.connectionId as string;
    const currentDatabase = route.query.database as string;
    
    if (currentConnectionId !== connection.id || currentDatabase !== database) {
      router.push({
        query: {
          connectionId: connection.id,
          database: database
        }
      });
    }
  }

  loadDatabaseInfo(connection, database);
  loadTablesForDatabase(connection, database, true);
}

async function loadTablesForDatabase(connection: ConnectionEntity, database: string, forceRefresh = false): Promise<void> {
  const dbKey = `${connection.id}-${database}`;

  // 同一库已有请求在飞：复用它，而不是直接 return。
  // 否则调用方 await 到的是「什么都没加载」，此时读表缓存必然是空的
  // （宿主树带 table 参数导航时，表详情页就因此打不开）。
  const inflight = inflightTables.get(dbKey);
  if (inflight) return inflight;

  // 检查缓存
  if (!forceRefresh && tableCache.value.has(dbKey)) {
    return;
  }

  loadingTables.value.add(dbKey);

  const task = (async () => {
    try {
      const info = await databaseService.getDatabaseInfo(connection.id, database);
      const tables = info?.data?.tables || [];

      // 使用新的 Map 实例来触发响应式更新
      const newCache = new Map(tableCache.value);
      newCache.set(dbKey, tables);
      tableCache.value = newCache;
    } catch (error) {
      console.error('加载表失败:', error);
    

      modal.error(error.msg || error.message || t('explorer.loadTablesFailed'), {
        operation: 'LOAD_TABLES',
        database: database,
        stack: error.stack
      });
    
      const newCache = new Map(tableCache.value);
      newCache.set(dbKey, []);
      tableCache.value = newCache;
    } finally {
      loadingTables.value.delete(dbKey);
      inflightTables.delete(dbKey);
    }
  })();

  inflightTables.set(dbKey, task);
  return task;
}

async function loadDatabaseInfo(connection: ConnectionEntity, database: string, forceRefresh = false) {
  const dbKey = `${connection.id}-${database}`;
  
  try {
    const info = await databaseService.getDatabaseInfo(connection.id || '', database);
    databaseInfoCache.value.set(dbKey, info.data);

    loadTablesForDatabase(connection, database, forceRefresh);
  } catch (error) {
    console.error('加载数据库信息失败:', error);
    

    modal.error(error.msg || error.message || t('explorer.loadDatabaseInfoFailed'), {
      operation: 'LOAD_DATABASE_INFO',
      database: database,
      stack: error.stack
    });
  }
}

function selectTable(connection: ConnectionEntity, database: string, table: TableEntity) {
  selectedConnection.value = connection;
  selectedDatabase.value = database;
  selectedTable.value = table;
  activeTableTab.value = 'data';
  
  loadTableData(connection, database, table.name);
  loadTableStructure(connection, database, table.name);
}

/**
 * 面包屑导航：点击「连接」返回连接概览（清除数据库与表选择）。
 * 同时同步 URL query，保证宿主侧标题与前进/后退一致。
 */
function goToConnection() {
  selectedDatabase.value = '';
  selectedTable.value = null;
  activeTab.value = 'overview';
  if (!isUpdatingFromUrl) {
    router.push({ query: { connectionId: selectedConnection.value?.id } });
  }
}

/**
 * 面包屑导航：点击「数据库」返回数据库详情（清除表选择）。
 */
function goToDatabase() {
  selectedTable.value = null;
  activeTab.value = 'tables';
  if (!isUpdatingFromUrl) {
    router.push({
      query: {
        connectionId: selectedConnection.value?.id,
        database: selectedDatabase.value
      }
    });
  }
}

async function loadTableData(connection: ConnectionEntity, database: string, tableName: string, page: number = 1, pageSize: number = 50, searchQuery?: string) {
  try {
    isGlobalLoading.value = true;
    loadingMessage.value = t('explorer.loadingTableData', { name: tableName });
    
    // 构建WHERE条件用于搜索
    let whereClause = '';
    if (searchQuery && searchQuery.trim()) {
      const searchTerm = searchQuery.trim();
      
      // 根据表结构动态构建搜索条件
      if (tableStructure.value?.columns && tableStructure.value.columns.length > 0) {
        const searchableColumns = tableStructure.value.columns.filter((col: any) => {
          // 只搜索字符串类型和数字类型的列
          const type = col.type?.toLowerCase() || '';
          return type.includes('char') || type.includes('text') || type.includes('varchar') || 
                 type.includes('int') || type.includes('decimal') || type.includes('float');
        });
        
        if (searchableColumns.length > 0) {
          const conditions = searchableColumns.map((col: any) => {
            const columnName = col.name;
            const type = col.type?.toLowerCase() || '';
            
            if (type.includes('int') || type.includes('decimal') || type.includes('float')) {
              // 数字类型直接比较
              return `${columnName} = '${searchTerm}'`;
            } else {
              // 字符串类型使用LIKE模糊匹配
              return `${columnName} LIKE '%${searchTerm}%'`;
            }
          });
          
          whereClause = `WHERE (${conditions.join(' OR ')})`;
        }
      } else {
        // 如果没有表结构信息，使用默认搜索条件
        whereClause = `WHERE column1 LIKE '%${searchTerm}%' OR column2 LIKE '%${searchTerm}%'`;
      }
    }
    
    const response = await databaseService.getTableData(
      connection.id, 
      database, 
      tableName, 
      page, 
      pageSize,
      whereClause
    );
    
    // 假设后端返回的数据格式为 { data: [], total: number }
    tableData.value = response?.data?.data || [];
    // 更新总记录数，假设后端返回total字段
    totalRecords.value = parseInt(response?.data?.total) || 0;
    
    // 更新当前页码
    currentPage.value = page;
    
  } catch (error) {
    console.error('加载表数据失败:', error);
    

    modal.error(error.msg || error.message || t('explorer.loadTableDataFailed'), {
      operation: 'LOAD_TABLE_DATA',
      table: tableName,
      stack: error.stack
    });
    tableData.value = [];
  } finally {
    isGlobalLoading.value = false;
  }
}

async function loadTableStructure(connection: ConnectionEntity, database: string, tableName: string) {
  try {
    const structure = await databaseService.getTableInfo(connection.id, database, tableName);
    tableStructure.value = structure.data;
    tableColumns.value = structure?.data.columns || [];
  } catch (error) {
    console.error('加载表结构失败:', error);
    

    modal.error(error.msg || error.message || t('explorer.loadTableStructureFailed'), {
      operation: 'LOAD_TABLE_STRUCTURE',
      table: tableName,
      stack: error.stack
    });
    tableStructure.value = null;
    tableColumns.value = [];
  }
}

function getDatabasesForConnection(connectionId: string): string[] {
  return databaseCache.value.get(connectionId) || [];
}

/**
 * 左侧树只展示表：视图不进树——点开会被当成表进入表详情（视图没有主键/索引/外键，
 * 结构页也不适用），视图统一由数据库详情页的"视图"标签页承载（独立 getViews 接口）。
 */
function getTablesForDatabase(connectionId: string | undefined, database: string): TableEntity[] {
  if(!connectionId) return [];
  const dbKey = `${connectionId}-${database}`;
  return pickTables(tableCache.value.get(dbKey) || []);
}

function editConnection(connection: ConnectionEntity) {
  connectionEditorRef.value?.showEditModal(connection);
}

async function testConnection(connection: ConnectionEntity) {
  try {
    const result = await connectionService.testConnection(connection);
    
    if (result.ret === 0 && result.data) {
      showToast('', t('explorer.testConnectionSuccess', { name: connection.name }), 'success');
    } else {
      showToast('', t('explorer.testConnectionFailed', { name: connection.name }), 'error');
    }
  } catch (error) {

    modal.error(error.msg || error.message || t('explorer.testConnectionError'), {
      operation: 'TEST_CONNECTION',
      connectionId: connection.id,
      stack: error.stack
    });
  }
}

function showAddConnectionModal() {
  connectionEditorRef.value?.showAddModal();
}

function onConnectionSaved() {
  loadConnections();
}

// 连接详情相关事件处理
function handleTestConnection(connection: ConnectionEntity) {
  testConnection(connection);
}

function handleEditConnection(connection: ConnectionEntity) {
  editConnection(connection);
}

function handleRefreshAll(connection: ConnectionEntity) {
  refreshConnection(connection);
}

function handleCreateDatabase() {
  if (selectedConnection.value) {
    // 刷新数据库缓存
    const connectionId = selectedConnection.value.id || '';
    
    // 强制重新加载数据库列表
    if (expandedConnections.value.has(connectionId)) {
      loadDatabasesForConnection(selectedConnection.value, true);
    }
  }
}

function refreshAll() {
  databaseCache.value.clear();
  tableCache.value.clear();
  databaseInfoCache.value.clear();
  loadConnections();
}

async function refreshTableData(page: number = 1, pageSize: number = 50, searchQuery?: string) {
  if (selectedConnection.value && selectedDatabase.value && selectedTable.value) {
    await loadTableData(selectedConnection.value, selectedDatabase.value, selectedTable.value.name, page, pageSize, searchQuery);
    // if (!searchQuery) {
    //   showToast('', '表数据已刷新', 'success');
    // }
  }
}

async function handleRefreshStructure() {
  if (selectedConnection.value && selectedDatabase.value && selectedTable.value) {
    await loadTableStructure(selectedConnection.value, selectedDatabase.value, selectedTable.value.name);
    showToast('', t('explorer.tableStructureRefreshed'), 'success');
  }
}

function insertNewRow() {
  showToast(t('common.tip'), t('explorer.featureInDev'), 'info');
}

function getDbTypeLabel(type: string): string {
  const labelMap: Record<string, string> = {
    mysql: 'MySQL',
    postgres: 'PostgreSQL',
    sqlite: 'SQLite',
    mssql: 'SQL Server',
    oracle: 'Oracle',
    remote: t('connection.typeRemote')
  };
  return labelMap[type] || type;
}

function getDbTypeIconClass(type: string): string {
  const classMap: Record<string, string> = {
    mysql: 'db-mysql',
    postgres: 'db-postgres',
    sqlite: 'db-sqlite',
    mssql: 'db-mssql',
    oracle: 'db-oracle'
  };
  return classMap[type] || 'db-default';
}

function getDbLogoClass(type: string): string {
  const classMap: Record<string, string> = {
    mysql: 'db-logo-mysql',
    postgres: 'db-logo-postgres',
    sqlite: 'db-logo-sqlite',
    mssql: 'db-logo-mssql',
    oracle: 'db-logo-oracle'
  };
  return classMap[type] || 'db-logo-default';
}

function getDbLogoText(type: string): string {
  const textMap: Record<string, string> = {
    mysql: 'M',
    postgres: 'P',
    sqlite: 'S',
    mssql: 'MS',
    oracle: 'O',
    remote: 'R'
  };
  return textMap[type] || 'D';
}

function formatSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatNumber(num: number): string {
  return num.toLocaleString();
}

function formatCellValue(value: any): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') {
    if (value.length > 50) return value.substring(0, 50) + '...';
  }
  return String(value);
}

async function refreshConnection(connection: ConnectionEntity) {
  // 清除缓存并重新加载
  databaseCache.value.delete(connection.id);
  
  // 如果该连接已展开，则重新加载数据库
  if (expandedConnections.value.has(connection.id)) {
    await loadDatabasesForConnection(connection, true);
  }
  
  showToast('', t('explorer.connectionRefreshed', { name: connection.name }), 'success');
}

async function refreshDatabase(connection: ConnectionEntity, database: string) {
  const dbKey = `${connection.id}-${database}`;
    selectedTable.value = null;
    
  // 清除缓存
  tableCache.value.delete(dbKey);
  databaseInfoCache.value.delete(dbKey);
  
  // 如果数据库已展开，则重新加载表
  if (expandedDatabases.value.has(dbKey)) {
    await loadTablesForDatabase(connection, database, true);
    await loadDatabaseInfo(connection, database);
  } else {
    // 如果数据库未展开，展开它并加载数据
    expandedDatabases.value.add(dbKey);
    await loadDatabaseInfo(connection, database);
  }
  
  showToast('', t('explorer.databaseRefreshed', { name: database }), 'success');
}

async function deleteDatabase(connection: ConnectionEntity, database: string) {
  const result = await modal.confirm(t('explorer.confirmDeleteDatabase', { name: database }));
  if (result) {
    try {
      isGlobalLoading.value = true;
      loadingMessage.value = t('explorer.deletingDatabase', { name: database });
      
      // 走后端 dropDatabase 路由：各方言的 DROP DATABASE 语法不同（MSSQL/Oracle/SQLite 等），
      // 不能在这里拼 MySQL 反引号 SQL。
      const result = await connectionService.dropDatabase(connection.id || '', database);
      
      if (result.ret === 0) {
        showToast(t('common.success'), t('explorer.databaseDeleted', { name: database }), 'success');
        
        // 清除缓存
        const connectionId = connection.id || '';
        const databases = databaseCache.value.get(connectionId) || [];
        databaseCache.value.set(connectionId, databases.filter(db => db !== database));
        
        // 如果删除的是当前选中的数据库，清除选中状态
        if (selectedDatabase.value === database) {
          selectedDatabase.value = '';
          selectedTable.value = null;
        }
        
        // 清除相关的缓存
        const dbKey = `${connection.id}-${database}`;
        tableCache.value.delete(dbKey);
        databaseInfoCache.value.delete(dbKey);
      } else {
        showToast(t('common.error'), `${t('explorer.deleteDatabaseFailed')}: ${result.error}`, 'error');
      }
    } catch (error) {
      console.error('删除数据库失败:', error);
      
      modal.error(error.msg || error.message || t('explorer.deleteDatabaseFailed'), {
        operation: 'DELETE_DATABASE',
        database: database,
        stack: error.stack
      });
    } finally {
      isGlobalLoading.value = false;
    }
  }
}

async function deleteConnection(connection: ConnectionEntity) {
  const result = await modal.confirm(t('explorer.confirmDeleteConnection', { name: connection.name }));
  if (result) {
    try {
      isGlobalLoading.value = true;
      loadingMessage.value = t('explorer.deletingConnection', { name: connection.name });

      // 删除连接
      await connectionService.deleteConnection(connection.id || '');

      showToast(t('common.success'), t('explorer.connectionDeleted', { name: connection.name }), 'success');
      
      // 从连接列表中移除
      const index = connections.value.findIndex(conn => conn.id === connection.id);
      if (index !== -1) {
        connections.value.splice(index, 1);
      }
      
      // 清除该连接的缓存
      databaseCache.value.delete(connection.id);
      tableCache.value.clear();
      databaseInfoCache.value.clear();
      expandedConnections.value.delete(connection.id);
      
      // 如果删除的是当前选中的连接，清除选中状态
      if (selectedConnection.value?.id === connection.id) {
        selectedConnection.value = null;
        selectedDatabase.value = '';
        selectedTable.value = null;
      }
    } catch (error) {
      console.error('删除连接失败:', error);
      
      modal.error(error.msg || error.message || t('explorer.deleteConnectionFailed'), {
        operation: 'DELETE_CONNECTION',
        connectionId: connection.id,
        stack: error.stack
      });
    } finally {
      isGlobalLoading.value = false;
    }
  }
}

async function refreshTable(connection: ConnectionEntity, database: string, table: TableEntity) {
  // 重新加载表数据和结构
  if (selectedTable.value?.name === table.name) {
    await loadTableData(connection, database, table.name);
    await loadTableStructure(connection, database, table.name);
  }
  
  showToast('', t('explorer.tableRefreshed', { name: table.name }), 'success');
}

// 新增的处理方法
function handleRefreshDatabase() {
  if (selectedConnection.value && selectedDatabase.value) {
    refreshDatabase(selectedConnection.value, selectedDatabase.value);
  }
}

async function handleTruncateTable() {
  if (!selectedTable.value || !selectedConnection.value || !selectedDatabase.value) return;

  const result = await modal.confirm(t('explorer.confirmTruncateTable', { name: selectedTable.value.name }));
  if (!result) return;
  try {
    isGlobalLoading.value = true;
    loadingMessage.value = t('explorer.truncatingTable', { name: selectedTable.value.name });

    const response = await databaseService.truncateTable(
      selectedConnection.value.id || '',
      selectedDatabase.value,
      selectedTable.value.name
    );
    if (response.ret !== 0) throw new Error(response.msg || t('explorer.truncateTableFailed'));

    await refreshTableData();
    showToast(t('common.success'), t('explorer.tableTruncated', { name: selectedTable.value.name }), 'success');
  } catch (error: any) {
    console.error('清空表失败:', error);
    modal.error(error.msg || error.message || t('explorer.truncateTableFailed'), {
      operation: 'TRUNCATE_TABLE',
      stack: error.stack
    });
  } finally {
    isGlobalLoading.value = false;
  }
}

async function handleExecuteSql(sql: string) {
  if (!selectedConnection.value) {
    showToast(t('common.error'), t('explorer.selectConnectionFirst'), 'error');
    return;
  }
  
  if (!sql.trim()) {
    showToast(t('common.error'), t('explorer.sqlCannotBeEmpty'), 'error');
    return;
  }
  
  try {
    // 清除之前的结果
    sqlResult.value = null;
    sqlExecuting.value = true;
    
    // 传入当前选中的数据库，如果选中的是表，则使用表所在的数据库
    const databaseName = selectedTable.value ? selectedDatabase.value : selectedDatabase.value;
    const result = await databaseService.executeQuery(selectedConnection.value.id, sql, databaseName);
    
    if (result.ret === 0 && result.data) {
      showToast('', t('explorer.sqlExecuted'), 'success');
      
      // 保存SQL执行结果用于展示
      if (result.data && Array.isArray(result.data)) {
        sqlResult.value = {
          success: true,
          data: result.data,
          columns: result.data.length > 0 ? Object.keys(result.data[0]) : [],
          affectedRows: result.affectedRows || 0,
          insertId: result.insertId || null
        };
      } else {
        sqlResult.value = {
          success: true,
          data: [],
          columns: [],
          affectedRows: result.data.affectedRows || 0,
          insertId: result.data.insertId || null
        };
        showToast('', t('explorer.sqlAffectedRows', { count: result.data.affectedRows || 0 }), 'success');
      }
    } else {
      sqlResult.value = {
        success: false,
        data: [],
        columns: [],
        affectedRows: 0,
        error: result.error
      };
      showToast(t('common.error'), `${t('explorer.sqlExecuteFailed')}: ${result.error}`, 'error');
    }
  } catch (error) {
    console.error('SQL执行失败:', error);
    sqlResult.value = {
      success: false,
      data: [],
      columns: [],
      affectedRows: 0,
      error: error?.message || ''
    };
    

    modal.error(error.msg || error.message || t('explorer.sqlExecuteFailed'), {
      operation: 'EXECUTE_SQL',
      sql: sql,
      stack: error.stack
    });
  } finally {
    sqlExecuting.value = false;
  }
}

function showToast(title: string, message: string, type: string = 'success') {
  toastRef.value?.addToast(title, message, type);
}
</script>

<style scoped>
.database-explorer {
  height: 100vh;
  min-height: 600px;
}

.explorer-layout {
  display: flex;
  height: 100%;
  background: var(--db-surface);
  overflow: hidden;
}

/* 左侧边栏 */
.explorer-sidebar {
  width: 264px;
  flex-shrink: 0;
  border-right: 1px solid var(--db-border);
  display: flex;
  flex-direction: column;
  background: var(--db-gray-light);
}

.sidebar-content {
  flex: 1;
  overflow-y: auto;
  padding: 0.5rem 0;
  display: flex;
  flex-direction: column;
}

.tree-container {
  flex: 1;
}

/* 工具信息样式 - 固定在左下角 */
.sidebar-tool-info {
  padding: 0.5rem 0.625rem;
  border-top: 1px solid var(--db-border);
  background: transparent;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.sidebar-tool-info:hover {
  background: var(--db-bg-soft);
}

.tool-logo {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  background: var(--db-primary-color);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 0.8125rem;
  flex-shrink: 0;
}

.tool-details {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.tool-name {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--db-black);
}

.tool-description {
  font-size: 0.75rem;
  color: var(--db-darker-color);
}

.sidebar-header {
  padding: 0.5rem 0.625rem;
  border-bottom: 1px solid var(--db-border);
  background: transparent;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.sidebar-title {
  margin: 0;
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--db-text-muted);
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.sidebar-title i {
  color: var(--db-text-muted);
}

.sidebar-actions {
  display: flex;
  gap: 0.25rem;
}

.sidebar-actions .btn {
  padding: 0.15rem 0.4rem;
  font-size: 0.75rem;
  border: 1px solid var(--db-border);
  background-color: transparent;
  color: var(--db-text-muted);
  border-radius: 4px;
  transition: all 0.15s ease;
}

.sidebar-actions .btn:hover {
  background-color: var(--db-bg-soft);
  border-color: var(--db-border-light);
  color: var(--db-dark-color);
}

.sidebar-actions .btn-outline-primary {
  border-color: var(--db-border);
  color: var(--db-text-muted);
}

.sidebar-actions .btn-outline-primary:hover {
  background-color: var(--db-primary-bg);
  border-color: var(--db-primary-color);
  color: var(--db-primary-color);
}

.sidebar-actions .btn-outline-success {
  border-color: var(--db-border);
  color: var(--db-text-muted);
}

.sidebar-actions .btn-outline-success:hover {
  background-color: var(--db-success-bg);
  border-color: var(--db-accent-color);
  color: var(--db-accent-color);
}

.sidebar-content {
  flex: 1;
  overflow-y: auto;
  padding: 0.25rem 0;
}

/* 树形结构 */
.tree-container {
  font-size: 0.8125rem;
  user-select: none;
}

.tree-node {
  margin-bottom: 0;
}

.tree-children {
  margin-left: 0.5rem;
  border-left: 1px solid var(--db-border);
  padding-left: 0.375rem;
}

.node-content {
  display: flex;
  align-items: center;
  padding: 0.175rem 0.5rem;
  cursor: pointer;
  transition: background-color 0.15s ease;
  position: relative;
  margin-right: 0.25rem;
  border-radius: 4px;
  gap: 0.125rem;
}

.node-expand {
  width: 14px;
  height: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-right: 0.125rem;
}

.node-expand i {
  font-size: 0.625rem;
  color: var(--db-text-muted);
  transition: transform 0.15s ease;
}

.node-expand i.expanded {
  transform: rotate(90deg);
}

.node-main {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
}

.node-content:hover {
  background-color: var(--db-bg-soft);
}

.tree-node.selected .node-content {
  background-color: var(--db-primary-bg);
  color: var(--db-dark-color);
  box-shadow: none;
}

.tree-node.selected .node-content::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--db-primary-color);
  border-radius: 2px 0 0 2px;
}

.node-icon {
  width: 16px;
  display: flex;
  justify-content: center;
  flex-shrink: 0;
  margin-right: 0.375rem;
}

.node-icon i {
  font-size: 0.8125rem;
  color: var(--db-text-muted);
}



.node-label {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.connection-name,
.database-name,
.table-name {
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}

.tree-node.selected .connection-name,
.tree-node.selected .database-name,
.tree-node.selected .table-name {
  font-weight: 500;
}

/* 类型 / 行数说明：走 VSCode 树的「描述文字」样式，浅灰无底色，减少噪声 */
.connection-type,
.table-info {
  font-size: 0.6875rem;
  color: var(--db-text-faint);
  background-color: transparent;
  padding: 0;
  border-radius: 0;
  font-weight: 400;
  white-space: nowrap;
}

.tree-node.selected .connection-type,
.tree-node.selected .table-info {
  background-color: transparent;
  color: var(--db-text-muted);
}

.node-actions {
  display: flex;
  gap: 0.125rem;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.node-content:hover .node-actions {
  opacity: 1;
}

.btn-icon {
  padding: 0;
  background: transparent;
  border: none;
  border-radius: 4px;
  transition: background-color 0.15s ease;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
}

.btn-icon:hover {
  background-color: var(--db-bg-soft);
}

.btn-icon i {
  font-size: 0.6875rem;
  color: var(--db-text-muted);
}

.tree-node.selected .btn-icon:hover {
  background-color: var(--db-bg-soft);
}

.tree-node.selected .btn-icon i {
  color: var(--db-text-muted);
}

.tree-node.selected .btn-icon:hover i {
  color: var(--db-dark-color);
}

.btn-icon-danger:hover {
  background-color: var(--db-danger-bg);
}

.btn-icon-danger:hover i {
  color: #dc2626;
}

.node-spinner {
  display: flex;
  align-items: center;
  justify-content: center;
}

.spinner-border-sm {
  width: 1rem;
  height: 1rem;
  border-width: 0.15em;
}

/* 连接节点样式 */
.connection-content {
  font-weight: 500;
  color: var(--db-text-body);
}

.connection-content:hover {
  background-color: var(--db-bg-soft);
}

.tree-node.selected .connection-content {
  background-color: var(--db-primary-bg);
  color: var(--db-dark-color);
}

/* 数据库节点样式 */
.database-content {
  color: var(--db-text-body);
}

.database-content:hover {
  background-color: var(--db-bg-soft);
}

.tree-node.selected .database-content {
  background-color: var(--db-primary-bg);
  color: var(--db-dark-color);
}

/* 表节点样式 */
.table-content {
  color: var(--db-text-body);
}

.table-content:hover {
  background-color: var(--db-bg-soft);
}

.tree-node.selected .table-content {
  background-color: var(--db-primary-bg);
  color: var(--db-dark-color);
}

/* 数据库品牌色彩 */
.db-mysql { 
  color: #00758f !important; 
  background: #00758f;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

.db-mysql-bg { background: #00758f; }

.db-postgres { 
  color: #336791 !important; 
  background: #336791;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

.db-postgres-bg { background: #336791; }

.db-sqlite { 
  color: #003b57 !important; 
  background: #003b57;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

.db-sqlite-bg { background: #003b57; }

.db-mssql { 
  color: #cc2927 !important; 
  background: #cc2927;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

.db-mssql-bg { background: #cc2927; }

.db-oracle { 
  color: #f80000 !important; 
  background: #f80000;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

.db-oracle-bg { background: #f80000; }

.db-default { 
  color: var(--db-text-muted) !important; 
  background: linear-gradient(135deg, var(--db-text-muted), var(--db-gray-dark));
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
}

.db-default-bg { background: linear-gradient(135deg, var(--db-text-muted), var(--db-gray-dark)); }

.tree-node.selected .db-mysql,
.tree-node.selected .db-postgres,
.tree-node.selected .db-sqlite,
.tree-node.selected .db-mssql,
.tree-node.selected .db-oracle,
.tree-node.selected .db-default {
  color: var(--db-on-accent) !important;
  background: none;
  -webkit-text-fill-color: var(--db-on-accent);
}

/* 数据库Logo图标 */
.db-logo {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 0.625rem;
  line-height: 1;
  color: var(--db-on-accent);
}

.db-logo-mysql {
  background: #00758f;
  border: 1px solid #004d61;
}

.db-logo-postgres {
  background: #336791;
  border: 1px solid #244566;
}

.db-logo-sqlite {
  background: #003b57;
  border: 1px solid #002939;
}

.db-logo-mssql {
  background: #cc2927;
  border: 1px solid #8b1f1d;
}

.db-logo-oracle {
  background: #f80000;
  border: 1px solid #b30000;
}

.db-logo-default {
  background: linear-gradient(135deg, var(--db-text-muted), var(--db-gray-dark));
  border: 1px solid var(--db-darker-color);
}

/* 右侧主内容 */
.explorer-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  height: 100%;
}

/* 详情组件容器 */
.explorer-main > * {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.content-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.nav-tabs {
  background: var(--db-light-color);
  border-bottom: 1px solid var(--db-gray-medium);
  padding: 0 1rem;
}

.nav-link {
  border: none;
  background: transparent;
  color: var(--db-darker-color);
  padding: 1rem 1.5rem;
  font-weight: 500;
  transition: all 0.2s ease;
}

.nav-link:hover {
  color: #667eea;
  background: rgba(102, 126, 234, 0.1);
}

.nav-link.active {
  color: #667eea;
  background: var(--db-surface);
  border-bottom: 2px solid #667eea;
}

.tab-content {
  flex: 1;
  overflow-y: auto;
  padding: 1.25rem;
  height: calc(100% - 60px); /* 减去导航栏高度 */
}

/* 概览样式 */
.overview-section {
  padding: 1rem 0;
}

.info-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 0.75rem;
}

.info-card {
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-border) 100%);
  border-radius: 8px;
  padding: 0.875rem;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  border: 1px solid var(--db-gray-medium);
}

.card-icon {
  width: 36px;
  height: 36px;
  background: var(--db-primary-color);
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 1rem;
}

.card-content h6 {
  margin: 0 0 0.25rem 0;
  color: var(--db-darker-color);
  font-size: 0.8125rem;
  font-weight: 500;
}

.card-value {
  margin: 0;
  color: var(--db-dark-color);
  font-weight: 600;
  font-size: 1rem;
}

/* 表格网格 */
.table-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 0.75rem;
}

.table-card {
  background: var(--db-surface);
  border: 1px solid var(--db-gray-medium);
  border-radius: 8px;
  padding: 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.table-card:hover {
  border-color: var(--db-primary-color);
  box-shadow: 0 4px 12px rgba(102, 126, 234, 0.15);
  transform: translateY(-2px);
}

.table-card .card-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.table-icon {
  width: 28px;
  height: 28px;
  background: var(--db-accent-color);
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
}

.table-name {
  font-weight: 600;
  color: var(--db-dark-color);
}

.table-stats {
  display: flex;
  gap: 0.75rem;
  margin-bottom: 0.5rem;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.stat-label {
  font-size: 0.75rem;
  color: var(--db-darker-color);
}

.stat-value {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--db-black);
}

.table-comment {
  font-size: 0.75rem;
  color: var(--db-darker-color);
  font-style: italic;
}

/* 数据工具栏 */
.data-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
  padding: 0.75rem;
  background: var(--db-light-color);
  border-radius: 8px;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

/* 空状态 */
.empty-state,
.default-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--db-darker-color);
  text-align: center;
}

.empty-icon,
.default-icon {
  font-size: 1.75rem;
  margin-bottom: 0.5rem;
  opacity: 0.4;
}

.empty-text h5,
.default-content h5 {
  color: var(--db-dark-color);
  margin-bottom: 0.5rem;
}

/* 批量导入 / 导出弹窗 */
.imex-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
}

.imex-dialog {
  position: relative;
  width: min(1100px, 94vw);
  max-height: 90vh;
  overflow: auto;
  background: var(--db-bg-primary, #fff);
  border-radius: 8px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
}

.imex-close {
  position: absolute;
  top: 8px;
  right: 12px;
  z-index: 1;
  border: none;
  background: transparent;
  font-size: 22px;
  line-height: 1;
  color: var(--db-text-muted, #888);
  cursor: pointer;
}

/* 响应式 */
@media (max-width: 768px) {
  .explorer-layout {
    flex-direction: column;
  }
  
  .explorer-sidebar {
    width: 100%;
    height: 40vh;
    border-right: none;
    border-bottom: 1px solid var(--db-gray-medium);
  }
  
  .info-cards {
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  }
  
  .table-grid {
    grid-template-columns: 1fr;
  }
}
</style>