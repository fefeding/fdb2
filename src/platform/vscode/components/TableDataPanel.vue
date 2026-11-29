<template>
  <div class="table-data-panel">
    <div class="toolbar">
      <div class="toolbar-title">
        数据：<strong>{{ table }}</strong>
        <span class="muted">（{{ database }}）</span>
      </div>
      <div class="tabs">
        <button :class="['tab', { active: tab === 'data' }]" @click="tab = 'data'">数据</button>
        <button :class="['tab', { active: tab === 'structure' }]" @click="tab = 'structure'">结构</button>
      </div>
      <div class="toolbar-actions">
        <template v-if="tab === 'data'">
          <input
            v-model="where"
            class="where-input"
            :placeholder="wherePlaceholder"
            @keyup.enter="loadData(1)"
          />
          <button class="btn btn-secondary" @click="loadData(1)">筛选</button>
          <button class="btn btn-secondary" @click="refresh">刷新</button>
          <button class="btn btn-secondary" @click="prevPage" :disabled="page <= 1">上一页</button>
          <span class="page-info">第 {{ page }} / {{ totalPages }} 页（共 {{ total }} 行）</span>
          <button class="btn btn-secondary" @click="nextPage" :disabled="page >= totalPages">下一页</button>
          <span class="toolbar-divider"></span>
          <template v-if="isDocDb">
            <button class="btn btn-secondary" @click="openDataEditor(false)">{{ $t('tableDetail.insertDocument') }}</button>
          </template>
          <template v-else>
            <button class="btn btn-secondary" @click="openDataEditor(false)">{{ $t('vscodeTableData.insertRow') }}</button>
            <button class="btn btn-secondary" :disabled="selectedRowIndex < 0" @click="openDataEditor(true)">{{ $t('vscodeTableData.editSelectedRow') }}</button>
            <button class="btn btn-danger" :disabled="selectedRowIndex < 0" @click="deleteSelectedRow">{{ $t('vscodeTableData.deleteSelectedRow') }}</button>
            <button class="btn btn-danger" @click="truncateCurrentTable">{{ $t('tableDetail.truncateTable') }}</button>
            <button class="btn btn-danger" @click="dropCurrentTable">{{ $t('tableDetail.dropTable') }}</button>
          </template>
          <select v-model="exportFormat" class="export-format" :aria-label="$t('importExport.exportFormat')">
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
            <option value="sql">SQL</option>
            <option value="excel">Excel</option>
          </select>
          <button class="btn btn-secondary" :disabled="exporting" @click="exportCurrentTable">
            <span v-if="exporting" class="spinner-border spinner-border-sm me-1" role="status"></span>
            {{ exporting ? $t('common.exporting') : $t('common.export') }}
          </button>
        </template>
        <template v-else>
          <button class="btn btn-secondary" @click="loadStructure">刷新</button>
        </template>
      </div>
    </div>
    <ExportProgress v-if="exporting" :rows="processedRows" :seconds="elapsedSeconds" :phase="phase" />

    <div class="content">
      <div v-if="loading" class="loading">
        <div class="spinner"></div>
        <div>加载中...</div>
      </div>

      <template v-else-if="tab === 'data'">
        <div v-if="loadError" class="error">{{ loadError }}</div>
        <!-- 文档型（MongoDB）：按 JSON 文档渲染，保留嵌套结构 -->
        <div v-else-if="isDocDb" class="doc-list">
          <div v-if="documents.length === 0" class="empty">暂无文档</div>
          <div v-for="(doc, idx) in documents" :key="doc._id || idx" class="doc-card">
            <div class="doc-head">
              <span class="doc-id">_id: {{ doc._id }}</span>
              <template v-if="editingDocId === doc._id">
                <button class="btn btn-sm btn-secondary" @click="formatDoc">格式化</button>
                <button class="btn btn-sm btn-primary" @click="saveDoc(doc)">保存</button>
                <button class="btn btn-sm btn-secondary" @click="cancelEdit">取消</button>
              </template>
              <template v-else>
                <button class="btn btn-sm btn-secondary" @click="editDoc(doc)">编辑</button>
                <button class="btn btn-sm btn-danger" @click="deleteDoc(doc)">删除</button>
              </template>
            </div>
            <!-- webview 内 prompt 不可用，改为内联 JSON 编辑 -->
            <textarea
              v-if="editingDocId === doc._id"
              class="doc-editor"
              rows="12"
              v-model="editingDocJson"
            ></textarea>
            <pre v-else class="doc-json">{{ JSON.stringify(doc, null, 2) }}</pre>
            <div v-if="docError" class="error">{{ docError }}</div>
          </div>
        </div>
        <div v-else-if="columns.length === 0" class="empty">暂无数据</div>
        <div v-else class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th v-for="col in columns" :key="col">{{ col }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, idx) in rows"
                :key="idx"
                :class="{ selected: selectedRowIndex === idx }"
                @click="selectedRowIndex = idx"
              >
                <td v-for="(cell, ci) in row" :key="ci">{{ formatCell(cell) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <template v-else>
        <div v-if="structError" class="error">{{ structError }}</div>
        <template v-else>
          <h3 class="section-title">列 (Columns)</h3>
          <div class="table-wrap" v-if="columns2.length">
            <table class="data-table">
              <thead>
                <tr>
                  <th>列名</th><th>类型</th><th>可空</th><th>键</th><th>默认值</th><th>注释</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="col in columns2" :key="col.name">
                  <td>{{ col.name }}</td>
                  <td>{{ col.type }}</td>
                  <td>{{ col.nullable === false || col.notNull ? 'NO' : 'YES' }}</td>
                  <td>{{ col.isPrimary ? 'PK' : col.isUnique ? 'UNIQUE' : '' }}</td>
                  <td>{{ formatValue(col.defaultValue) }}</td>
                  <td>{{ col.comment || '' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="empty">无列信息</div>

          <h3 class="section-title">索引 (Indexes)</h3>
          <div class="table-wrap" v-if="indexes.length">
            <table class="data-table">
              <thead>
                <tr><th>索引名</th><th>类型</th><th>列</th><th>唯一</th></tr>
              </thead>
              <tbody>
                <tr v-for="idx in indexes" :key="idx.name">
                  <td>{{ idx.name }}</td>
                  <td>{{ idx.type }}</td>
                  <td>{{ (idx.columns || []).join(', ') }}</td>
                  <td>{{ idx.unique ? 'YES' : 'NO' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="empty">无索引信息</div>

          <h3 class="section-title">外键 (Foreign Keys)</h3>
          <div class="table-wrap" v-if="foreignKeys.length">
            <table class="data-table">
              <thead>
                <tr><th>列</th><th>引用表</th><th>引用列</th></tr>
              </thead>
              <tbody>
                <tr v-for="(fk, i) in foreignKeys" :key="i">
                  <td>{{ fk.column }}</td>
                  <td>{{ fk.referencedTable }}</td>
                  <td>{{ fk.referencedColumn }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="empty">无外键信息</div>
        </template>
      </template>
    </div>

    <DataEditor
      :visible="showDataEditor"
      :is-edit="editingRow !== null"
      :data="editingRow"
      :columns="editorColumns"
      :connection="editorConnection"
      :database="database"
      :table-name="table"
      @close="closeDataEditor"
      @submit="handleDataSubmit"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { getVSCodeBridge } from '../bridge';
import { isDocumentDb } from '@/typings/database-types';
import { toast } from '@/utils/toast';
import { modal } from '@/utils/modal';
import { DatabaseService } from '@/service/database';
import DataEditor from '@/platform/database/components/data-editor.vue';
import ExportProgress from '@/platform/database/components/export-progress.vue';
import { useExportTask } from '@/platform/database/utils/export-task';
import { isVscodeWebview, vscodePickSaveFolder, vscodeNotifyExported } from '../rpc';

const vscode = getVSCodeBridge();
const { t } = useI18n();
// 与桌面端共用同一个 service：VSCode webview 下 request() 自动走 apiRequest 消息桥，
// 因此这些写操作无需在宿主协议里再增加一套专用命令。
const databaseService = new DatabaseService();
const { exporting, processedRows, elapsedSeconds, phase, run: runExport } = useExportTask();

const connectionId = ref('');
const database = ref('');
const table = ref('');
// 连接类型：由宿主随 init 下发，用于判断是否文档模式（MongoDB）
const dbType = ref('');
const isDocDb = computed(() => isDocumentDb(dbType.value));
// 占位提示按数据模型区分：文档型用 JSON 过滤条件，关系型用 SQL WHERE
const wherePlaceholder = computed(() =>
  isDocDb.value ? 'JSON 过滤条件，例如 {"status":"active"}' : 'WHERE 条件，例如 age > 18'
);

const tab = ref<'data' | 'structure'>('data');

// 数据
const columns = ref<string[]>([]);
const rows = ref<any[]>([]);
// 文档型（MongoDB）原始文档
const documents = ref<any[]>([]);
// 内联 JSON 编辑态
const editingDocId = ref('');
const editingDocJson = ref('');
const docError = ref('');
const total = ref(0);
const page = ref(1);
const pageSize = ref(100);
const where = ref('');
const loading = ref(false);

// 结构
const columns2 = ref<any[]>([]);
const indexes = ref<any[]>([]);
const foreignKeys = ref<any[]>([]);
const structError = ref('');
// 数据加载错误（与结构错误分开，避免吞错）
const loadError = ref('');

// 行选择与编辑器（关系型行 CRUD / MongoDB 文档新增复用桌面端 DataEditor）
const selectedRowIndex = ref(-1);
const showDataEditor = ref(false);
const editingRow = ref<any>(null);
const exportFormat = ref<'csv' | 'json' | 'sql' | 'excel'>('csv');
// DataEditor 只需要 type 判断文档模型；宿主 init 已下发了真实连接类型
const editorConnection = computed(() => ({ id: connectionId.value, type: dbType.value, database: database.value }));
const editorColumns = computed(() => columns2.value);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));

let disposeMessageListener: (() => void) | undefined;

onMounted(() => {
  vscode.postMessage({ command: 'ready' });
  disposeMessageListener = vscode.onMessage((message: any) => {
    if (message.command === 'init') {
      connectionId.value = message.data.connectionId;
      database.value = message.data.database;
      table.value = message.data.table;
      dbType.value = message.data.type || '';
      loadData(1);
      loadStructure();
    } else if (message.command === 'documents') {
      const d = message.data;
      documents.value = d.documents || [];
      total.value = d.total || 0;
      page.value = d.page || 1;
      pageSize.value = d.pageSize || 100;
      loadError.value = '';
      loading.value = false;
      selectedRowIndex.value = -1;
    } else if (message.command === 'tableData') {
      const d = message.data;
      columns.value = d.columns || [];
      rows.value = d.rows || [];
      total.value = d.total || 0;
      page.value = d.page || 1;
      pageSize.value = d.pageSize || 100;
      loadError.value = '';
      loading.value = false;
      selectedRowIndex.value = -1;
    } else if (message.command === 'tableInfo') {
      const info = message.data || {};
      columns2.value = info.columns || [];
      indexes.value = info.indexes || [];
      foreignKeys.value = info.foreignKeys || [];
    } else if (message.command === 'error') {
      loading.value = false;
      const msg = '加载失败: ' + message.data;
      structError.value = msg;
      loadError.value = msg;
    } else if (message.command === 'documentSaved') {
      // 文档新增/更新/删除的宿主回执：用 toast 反馈，避免再弹 modal 与确认框叠加
      const res = message.data || {};
      if (res.ret === 0) {
        toast.success(res.msg || '操作成功');
        loadData(page.value);
      } else {
        toast.error(res.msg || '操作失败');
      }
    }
  });
});

onUnmounted(() => disposeMessageListener?.());

function loadData(p: number) {
  if (!connectionId.value) return;
  loading.value = true;
  loadError.value = '';
  vscode.postMessage({
    command: 'getTableData',
    data: {
      id: connectionId.value,
      database: database.value,
      table: table.value,
      page: p,
      pageSize: pageSize.value,
      where: where.value || undefined,
      // 文档型：要求宿主返回原始文档而不是 columns/rows 扁平结构
      ...(isDocDb.value ? { document: true } : {})
    }
  });
}

// ---- 文档型（MongoDB）编辑/删除：按 _id 定位 ----
function editDoc(doc: any) {
  editingDocId.value = String(doc._id);
  editingDocJson.value = JSON.stringify(doc, null, 2);
  docError.value = '';
}

function cancelEdit() {
  editingDocId.value = '';
  editingDocJson.value = '';
  docError.value = '';
}

function formatDoc() {
  try {
    editingDocJson.value = JSON.stringify(JSON.parse(editingDocJson.value), null, 2);
    docError.value = '';
  } catch (e: any) {
    docError.value = 'JSON 格式错误：' + (e?.message || e);
  }
}

function saveDoc(doc: any) {
  let parsed: any;
  try {
    parsed = JSON.parse(editingDocJson.value);
  } catch (e: any) {
    docError.value = 'JSON 格式错误：' + (e?.message || e);
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    docError.value = '请提供一个 JSON 对象';
    return;
  }
  docError.value = '';
  vscode.postMessage({
    command: 'updateDocument',
    data: {
      id: connectionId.value,
      database: database.value,
      table: table.value,
      docId: String(doc._id),
      data: parsed
    }
  });
  cancelEdit();
  // 成功/失败由宿主回传的 documentSaved 消息处理（toast 反馈 + 列表刷新）
}

function deleteDoc(doc: any) {
  if (!window.confirm('确认删除该文档？')) return;
  vscode.postMessage({
    command: 'deleteDocument',
    data: {
      id: connectionId.value,
      database: database.value,
      table: table.value,
      docId: String(doc._id)
    }
  });
  // 成功/失败由宿主回传的 documentSaved 消息处理（toast 反馈 + 列表刷新）
}

function loadStructure() {
  if (!connectionId.value) return;
  vscode.postMessage({
    command: 'getTableInfo',
    data: {
      id: connectionId.value,
      database: database.value,
      table: table.value
    }
  });
}

function refresh() {
  loadData(page.value);
}

function prevPage() {
  if (page.value > 1) loadData(page.value - 1);
}

function nextPage() {
  if (page.value < totalPages.value) loadData(page.value + 1);
}

/** 当前选中行 -> 列名映射（后端 updateData/deleteData 的 where 契约） */
function currentRowObject(): any | null {
  const idx = selectedRowIndex.value;
  if (idx < 0 || idx >= rows.value.length) return null;
  const row: any = {};
  columns.value.forEach((col, ci) => {
    row[col] = rows.value[idx]?.[ci];
  });
  return row;
}

/** 优先用主键定位；没有主键的表退化为用整行原始值定位，避免误改全表 */
function buildWhere(row: any): Record<string, any> {
  const primaryKeys = columns2.value.filter((c: any) => c.isPrimary).map((c: any) => c.name as string);
  const keys = primaryKeys.length > 0 ? primaryKeys : columns.value;
  const where: Record<string, any> = {};
  keys.forEach((key) => {
    where[key] = row[key];
  });
  return where;
}

function openDataEditor(isEdit: boolean) {
  if (isEdit) {
    const row = currentRowObject();
    if (!row) {
      toast.warning(t('vscodeTableData.selectRowFirst'));
      return;
    }
    editingRow.value = row;
  } else {
    editingRow.value = null;
  }
  showDataEditor.value = true;
}

function closeDataEditor() {
  showDataEditor.value = false;
  editingRow.value = null;
}

/**
 * DataEditor 内部完成 INSERT/UPDATE 与失败提示（关系型带主键 WHERE，文档型按 _id 定位）；
 * 提交失败时不会 emit，submit 事件仅在后端返回 ret=0 时发出。这里只负责成功后刷新列表，不重复提示错误。
 */
function handleDataSubmit(resp: any) {
  if (resp?.ret !== 0) return;
  closeDataEditor();
  loadData(page.value);
  loadStructure();
}

async function deleteSelectedRow() {
  const row = currentRowObject();
  if (!row) return;
  const confirmed = await modal.confirm(t('vscodeTableData.confirmDeleteRow'));
  if (!confirmed) return;
  const where = buildWhere(row);
  if (Object.keys(where).length === 0) {
    toast.warning(t('vscodeTableData.noDeleteCondition'));
    return;
  }
  try {
    const resp = await databaseService.deleteData(connectionId.value, database.value, table.value, where);
    if (resp.ret === 0) {
      toast.success(t('vscodeTableData.rowDeleted'));
      selectedRowIndex.value = -1;
      loadData(page.value);
    } else {
      toast.error(resp.msg || t('tableDetail.deleteFailed'));
    }
  } catch (e: any) {
    toast.error(e?.message || String(e));
  }
}

async function truncateCurrentTable() {
  const confirmed = await modal.confirm(t('explorer.confirmTruncateTable', { name: table.value }));
  if (!confirmed) return;
  try {
    const resp = await databaseService.truncateTable(connectionId.value, database.value, table.value);
    if (resp.ret === 0) {
      toast.success(t('explorer.tableTruncated', { name: table.value }));
      selectedRowIndex.value = -1;
      loadData(1);
    } else {
      toast.error(resp.msg || t('explorer.truncateTableFailed'));
    }
  } catch (e: any) {
    toast.error(e?.message || String(e));
  }
}

async function dropCurrentTable() {
  const confirmed = await modal.confirm(t('vscodeTableData.confirmDrop', { table: table.value }));
  if (!confirmed) return;
  try {
    const resp = await databaseService.dropTable(connectionId.value, database.value, table.value);
    if (resp.ret === 0) {
      toast.success(t('vscodeTableData.tableDropped'));
      vscode.postMessage({ command: 'refreshTree' });
      selectedRowIndex.value = -1;
      columns.value = [];
      rows.value = [];
      documents.value = [];
      columns2.value = [];
      indexes.value = [];
      foreignKeys.value = [];
      total.value = 0;
    } else {
      toast.error(resp.msg || t('tableDetail.dropFailed'));
    }
  } catch (e: any) {
    toast.error(e?.message || String(e));
  }
}

async function exportCurrentTable() {
  await runExport(async ({ jobId }) => {
    try {
      // webview 内 <a download> 不落盘；先让用户选目录，后端直接写到该目录
      let options: { path?: string; jobId: string } = { jobId };
      if (isVscodeWebview()) {
        const dir = await vscodePickSaveFolder();
        if (dir === null) return;
        options = { path: dir, jobId };
      }
      let resp: any;
      switch (exportFormat.value) {
        case 'json':
          resp = await databaseService.exportTableDataToJSON(connectionId.value, database.value, table.value, options);
          break;
        case 'sql':
          resp = await databaseService.exportTableDataToSQL(connectionId.value, database.value, table.value, options);
          break;
        case 'excel':
          resp = await databaseService.exportTableDataToExcel(connectionId.value, database.value, table.value, options);
          break;
        default:
          resp = await databaseService.exportTableDataToCSV(connectionId.value, database.value, table.value, options);
      }
      if (resp.ret === 0 && resp.data) {
        if (isVscodeWebview()) vscodeNotifyExported(resp.data);
        else toast.success(t('vscodeTableData.exportedTo', { path: resp.data }));
      } else {
        toast.error(resp.msg || t('tableDetail.exportFailed'));
      }
    } catch (e: any) {
      toast.error(e?.message || String(e));
    }
  });
}

function formatCell(cell: any) {
  if (cell === null || cell === undefined) return 'NULL';
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  if (typeof cell === 'object') return JSON.stringify(cell);
  return String(cell);
}

function formatValue(v: any) {
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}
</script>

<style scoped>
.table-data-panel {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

.toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  background-color: var(--dbt-editorGroupHeader-tabsBackground);
  border-bottom: 1px solid var(--dbt-panel-border);
}

.toolbar-title {
  font-size: 14px;
}

.muted {
  color: var(--dbt-descriptionForeground);
  font-weight: 400;
}

.tabs {
  display: flex;
  gap: 4px;
}

.tab {
  padding: 4px 14px;
  border: 1px solid var(--dbt-panel-border);
  border-radius: 4px;
  background: transparent;
  color: var(--dbt-foreground);
  font-size: 12px;
  cursor: pointer;
}

.tab.active {
  background-color: var(--dbt-button-background);
  color: var(--dbt-button-foreground);
  border-color: var(--dbt-button-background);
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.where-input {
  flex: 1;
  min-width: 180px;
  padding: 5px 8px;
  border: 1px solid var(--dbt-input-border);
  background-color: var(--dbt-input-background);
  color: var(--dbt-input-foreground);
  border-radius: 4px;
}

.btn {
  padding: 5px 12px;
  border: none;
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
}

.btn-secondary {
  background-color: var(--dbt-button-secondaryBackground);
  color: var(--dbt-button-secondaryForeground);
}

.btn-danger {
  background-color: var(--dbt-inputValidation-errorBackground, #5a1d1d);
  color: var(--dbt-inputValidation-errorForeground, #fff);
}

.toolbar-divider {
  width: 1px;
  height: 18px;
  background: var(--dbt-panel-border);
  margin: 0 2px;
}

.export-format {
  padding: 4px 6px;
  border: 1px solid var(--dbt-input-border);
  background: var(--dbt-input-background);
  color: var(--dbt-input-foreground);
  border-radius: 4px;
  font-size: 12px;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.page-info {
  font-size: 12px;
  color: var(--dbt-descriptionForeground);
}

.content {
  flex: 1;
  overflow: auto;
  padding: 12px;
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

.data-table tbody tr.selected {
  background-color: var(--dbt-list-activeSelectionBackground, rgba(38, 79, 120, 0.45));
  color: var(--dbt-list-activeSelectionForeground, inherit);
}

.section-title {
  font-size: 14px;
  font-weight: 600;
  margin: 18px 0 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--dbt-panel-border);
}

.loading,
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 50px;
  color: var(--dbt-descriptionForeground);
}

.error {
  color: var(--dbt-errorForeground);
  padding: 12px;
}

.spinner {
  width: 26px;
  height: 26px;
  border: 3px solid var(--dbt-progressBar-background);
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

/* 文档型（MongoDB）：JSON 文档卡片 */
.doc-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.doc-card {
  border: 1px solid var(--dbt-panel-border, rgba(128, 128, 128, 0.35));
  border-radius: 4px;
  padding: 8px 10px;
}
.doc-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.doc-id {
  font-family: var(--dbt-editor-font-family, monospace);
  font-size: 12px;
  opacity: 0.8;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.doc-json,
.doc-editor {
  margin: 0;
  font-family: var(--dbt-editor-font-family, monospace);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.doc-editor {
  width: 100%;
  box-sizing: border-box;
  background: var(--dbt-input-background, inherit);
  color: var(--dbt-input-foreground, inherit);
  border: 1px solid var(--dbt-panel-border, rgba(128, 128, 128, 0.35));
  border-radius: 3px;
  padding: 6px 8px;
}
</style>
