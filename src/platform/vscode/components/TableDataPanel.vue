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
            @keyup.enter="applyFilter"
          />
          <button class="btn btn-secondary" @click="applyFilter">筛选</button>
          <button class="btn btn-secondary" @click="refresh">刷新</button>
          <button class="btn btn-secondary" @click="prevPage" :disabled="page <= 1">上一页</button>
          <span class="page-info">第 {{ page }} / {{ totalPages }} 页（共 {{ total }} 行）</span>
          <button class="btn btn-secondary" @click="nextPage" :disabled="page >= totalPages">下一页</button>
          <span class="toolbar-divider"></span>
          <template v-if="isDocDb">
            <button class="btn btn-secondary" @click="openDataEditor(false)">{{ $t('tableDetail.insertDocument') }}</button>
          </template>
          <template v-else>
            <button class="btn" :class="batchMode ? 'btn-primary' : 'btn-secondary'" @click="toggleBatchMode">
              {{ batchMode ? $t('vscodeTableData.exitBatch') : $t('vscodeTableData.batchEdit') }}
            </button>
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

    <div v-if="batchMode || hasPendingChanges" class="batch-toolbar">
      <span v-if="hasPendingChanges" class="batch-pending">
        {{ $t('tableDetail.batchPending', { updates: updateCount, inserts: insertCount }) }}
      </span>
      <span v-else class="batch-hint">{{ $t('tableDetail.batchHint') }}</span>
      <template v-if="hasPendingChanges">
        <button class="btn btn-primary" :disabled="saving" @click="previewVisible = true">
          {{ $t('tableDetail.batchPreview') }}
        </button>
        <button class="btn btn-secondary" :disabled="saving" @click="discardPending">
          {{ $t('tableDetail.batchDiscard') }}
        </button>
      </template>
    </div>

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
        <div v-else-if="columns.length === 0 && !pendingInserts.length" class="empty">暂无数据</div>
        <div v-else class="table-wrap">
          <div ref="gridSurfaceRef" class="grid-surface" tabindex="0" @paste="handlePaste" @keydown="handleGridKeydown">
            <table class="data-table">
              <thead>
                <tr>
                  <th v-for="col in columns" :key="col">{{ col }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(row, idx) in displayRows"
                  :key="idx"
                  :class="{ selected: !batchMode && selectedRowIndex === idx && idx < rows.length }"
                  @click="!batchMode && (selectedRowIndex = idx)"
                >
                  <td
                    v-for="(col, ci) in columns"
                    :key="ci"
                    :class="cellClass(idx, col)"
                    @click.stop="handleCellClick(idx, col, $event)"
                    @dblclick.stop="startInlineEdit(idx, col)"
                  >
                    <input
                      v-if="isInlineEditing(idx, col)"
                      :ref="setInlineInput"
                      v-model="inlineValue"
                      class="inline-cell-input"
                      @click.stop
                      @keydown.enter.prevent="commitInlineEdit"
                      @keydown.esc.prevent="cancelInlineEdit"
                      @blur="commitInlineEdit"
                    />
                    <span v-else :title="toDisplayValue(displayCellValue(idx, col), columnMap[col])">
                      <i v-if="isCellDirty(idx, col)" class="bi bi-pencil-square dirty-marker"></i>
                      {{ toDisplayValue(displayCellValue(idx, col), columnMap[col]) }}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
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

    <!-- 批量修改预览 -->
    <div v-if="previewVisible" class="preview-overlay" @click.self="previewVisible = false">
      <div class="preview-dialog">
        <div class="preview-header">
          <strong><i class="bi bi-list-check"></i> {{ $t('tableDetail.batchPreviewTitle') }}</strong>
          <button class="preview-close" :aria-label="$t('common.cancel')" @click="previewVisible = false">×</button>
        </div>
        <div class="preview-body">
          <div v-if="updateCount" class="preview-section">
            <h6>{{ $t('tableDetail.batchUpdates', { count: updateCount }) }}</h6>
            <table class="preview-table">
              <thead><tr>
                <th>{{ $t('tableDetail.batchRow') }}</th>
                <th>{{ $t('tableDetail.batchColumn') }}</th>
                <th>{{ $t('tableDetail.batchOld') }}</th>
                <th>{{ $t('tableDetail.batchNew') }}</th>
              </tr></thead>
              <tbody>
                <template v-for="update in updateList" :key="update.rowIndex">
                  <tr v-for="col in update.columns" :key="col">
                    <td>{{ describeRow(update.rowIndex) }}</td>
                    <td>{{ col }}</td>
                    <td class="muted">{{ toDisplayValue(update.original[col], columnMap[col]) }}</td>
                    <td><strong>{{ toDisplayValue(update.values[col], columnMap[col]) }}</strong></td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
          <div v-if="insertCount" class="preview-section">
            <h6>{{ $t('tableDetail.batchInserts', { count: insertCount }) }}</h6>
            <table class="preview-table">
              <thead><tr><th>#</th><th v-for="col in columns" :key="col">{{ col }}</th></tr></thead>
              <tbody>
                <tr v-for="(insert, i) in pendingInserts" :key="insert.key">
                  <td>{{ i + 1 }}</td>
                  <td v-for="col in columns" :key="col">{{ toDisplayValue(insert.values[col], columnMap[col]) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="preview-footer">
          <button class="btn btn-secondary" @click="previewVisible = false">{{ $t('common.cancel') }}</button>
          <button class="btn btn-primary" :disabled="saving" @click="savePending">
            <span v-if="saving" class="spinner-border spinner-border-sm me-1" role="status"></span>
            {{ $t('common.save') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, nextTick } from 'vue';
import { useI18n } from 'vue-i18n';
import { getVSCodeBridge } from '../bridge';
import { isDocumentDb } from '@/typings/database-types';
import type { ColumnEntity } from '@/typings/database';
import {
  parsePastedTable, coerceCellValue, isReadOnlyColumn, buildRowWhere,
  cellValuesEqual, toDisplayValue
} from '@/platform/database/utils/grid-batch';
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

// ---- 网格批量编辑（与桌面端 table-data-grid 共用 grid-batch 纯函数）----
type BatchCell = { row: number; col: string };
type BatchUpdate = { rowIndex: number; original: any; values: Record<string, any>; changed: Set<string> };
type BatchInsert = { key: number; values: Record<string, any> };

const batchMode = ref(false);
const gridSurfaceRef = ref<HTMLElement | null>(null);
const inlineInputRef = ref<HTMLInputElement | null>(null);
const activeCell = ref<BatchCell | null>(null);
const selectionEnd = ref<BatchCell | null>(null);
const pendingUpdates = ref<Map<number, BatchUpdate>>(new Map());
const pendingInserts = ref<BatchInsert[]>([]);
const inlineEdit = ref<{ addr: BatchCell; value: string } | null>(null);
const inlineValue = ref('');
const previewVisible = ref(false);
const saving = ref(false);
let insertSeq = 0;

// 面板数据列是列名字符串数组，结构信息由 tableInfo 消息下发；缺省时构造最小列定义，
// 保证没有结构信息也能按列名做类型推断与只读判断。
const columnEntityMap = computed<Record<string, ColumnEntity>>(() => {
  const map: Record<string, ColumnEntity> = {};
  columns.value.forEach(name => {
    const info = columns2.value.find((c: any) => c.name === name);
    map[name] = (info || { name, type: 'text' }) as ColumnEntity;
  });
  return map;
});
const columnMap = computed<Record<string, ColumnEntity | undefined>>(() => ({ ...columnEntityMap.value }));
const displayRows = computed(() => [
  ...rows.value,
  ...pendingInserts.value.map(insert => insert.values)
]);
const updateCount = computed(() => pendingUpdates.value.size);
const insertCount = computed(() => pendingInserts.value.length);
const hasPendingChanges = computed(() => updateCount.value + insertCount.value > 0);
const updateList = computed(() => Array.from(pendingUpdates.value.values()).map(update => ({
  ...update,
  columns: Array.from(update.changed)
})));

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

async function applyFilter() {
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  loadData(1);
}

async function refresh() {
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  loadData(page.value);
}

async function prevPage() {
  if (page.value <= 1) return;
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  loadData(page.value - 1);
}

async function nextPage() {
  if (page.value >= totalPages.value) return;
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  loadData(page.value + 1);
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

// ---- 网格批量编辑 ----
function setInlineInput(el: any) {
  if (el) inlineInputRef.value = el;
}

function toggleBatchMode() {
  batchMode.value = !batchMode.value;
  activeCell.value = null;
  selectionEnd.value = null;
  inlineEdit.value = null;
  const firstColumn = columns.value[0];
  if (batchMode.value && firstColumn && displayRows.value.length) {
    activeCell.value = { row: 0, col: firstColumn };
  }
  nextTick(() => gridSurfaceRef.value?.focus({ preventScroll: true }));
}

function clearPending() {
  pendingUpdates.value = new Map();
  pendingInserts.value = [];
  activeCell.value = null;
  selectionEnd.value = null;
  inlineEdit.value = null;
  previewVisible.value = false;
}

async function confirmDiscardOnNavigate(): Promise<boolean> {
  const confirmed = await modal.confirm(t('tableDetail.batchDiscardOnNavigate'));
  if (confirmed) clearPending();
  return confirmed;
}

/** 当前行按列名映射为对象，供 where 构造和 diff 预览使用 */
function rowObject(rowIndex: number): any {
  const row: any = {};
  columns.value.forEach((col, ci) => {
    row[col] = rowIndex < rows.value.length ? rows.value[rowIndex]?.[ci] : undefined;
  });
  return row;
}

function displayCellValue(rowIndex: number, columnName: string): any {
  if (rowIndex < rows.value.length) {
    const update = pendingUpdates.value.get(rowIndex);
    if (update && Object.prototype.hasOwnProperty.call(update.values, columnName)) {
      return update.values[columnName];
    }
    const ci = columns.value.indexOf(columnName);
    return rows.value[rowIndex]?.[ci];
  }
  return pendingInserts.value[rowIndex - rows.value.length]?.values[columnName];
}

function isCellDirty(rowIndex: number, columnName: string): boolean {
  if (rowIndex >= rows.value.length) {
    const value = pendingInserts.value[rowIndex - rows.value.length]?.values[columnName];
    return value !== undefined && value !== null && value !== '';
  }
  return Boolean(pendingUpdates.value.get(rowIndex)?.changed.has(columnName));
}

function isColumnReadOnly(columnName: string): boolean {
  const column = columnMap.value[columnName];
  return !column || isReadOnlyColumn(column);
}

function selectionBounds(): { minRow: number; maxRow: number; minCol: number; maxCol: number } | null {
  const start = activeCell.value;
  if (!start) return null;
  const end = selectionEnd.value || start;
  const startCol = columns.value.indexOf(start.col);
  const endCol = columns.value.indexOf(end.col);
  if (startCol < 0 || endCol < 0) return null;
  return {
    minRow: Math.min(start.row, end.row),
    maxRow: Math.max(start.row, end.row),
    minCol: Math.min(startCol, endCol),
    maxCol: Math.max(startCol, endCol)
  };
}

function cellClass(rowIndex: number, columnName: string): Record<string, boolean> {
  const bounds = selectionBounds();
  const ci = columns.value.indexOf(columnName);
  return {
    'cell-selected': batchMode.value && !!bounds &&
      rowIndex >= bounds.minRow && rowIndex <= bounds.maxRow &&
      ci >= bounds.minCol && ci <= bounds.maxCol,
    'cell-dirty': isCellDirty(rowIndex, columnName),
    'cell-readonly': isColumnReadOnly(columnName)
  };
}

function handleCellClick(rowIndex: number, columnName: string, event: MouseEvent) {
  if (!batchMode.value) return;
  const addr = { row: rowIndex, col: columnName };
  if (event?.shiftKey && activeCell.value) {
    selectionEnd.value = addr;
  } else {
    activeCell.value = addr;
    selectionEnd.value = null;
  }
  nextTick(() => gridSurfaceRef.value?.focus({ preventScroll: true }));
}

function applyValueToCell(rowIndex: number, columnName: string, raw: string): boolean {
  const column = columnMap.value[columnName];
  if (!column || isColumnReadOnly(columnName)) return false;
  const coerced = coerceCellValue(raw, column);
  if (coerced.error) {
    toast.warning(t('tableDetail.batchInvalidValue', { column: columnName }));
    return false;
  }

  if (rowIndex >= rows.value.length) {
    const offset = rowIndex - rows.value.length;
    while (pendingInserts.value.length <= offset) {
      pendingInserts.value.push({ key: ++insertSeq, values: {} });
    }
    const insert = pendingInserts.value[offset];
    if (!insert) return false;
    insert.values[columnName] = coerced.value;
    return true;
  }

  const original = rowObject(rowIndex);
  const unchanged = cellValuesEqual(original[columnName], coerced.value, column);
  if (unchanged && !pendingUpdates.value.get(rowIndex)?.changed.has(columnName)) return true;
  let update = pendingUpdates.value.get(rowIndex);
  if (!update) {
    update = { rowIndex, original, values: {}, changed: new Set<string>() };
    pendingUpdates.value.set(rowIndex, update);
  }
  update.values[columnName] = coerced.value;
  update.changed.add(columnName);
  if (unchanged) {
    update.changed.delete(columnName);
    delete update.values[columnName];
    if (!update.changed.size) pendingUpdates.value.delete(rowIndex);
  }
  return true;
}

/** 从 Excel 粘贴：含 Tab 视为 TSV，否则按 CSV 解析，从当前活动单元格向右下铺开 */
function handlePaste(event: ClipboardEvent) {
  if (!batchMode.value || !activeCell.value || inlineEdit.value) return;
  const text = event.clipboardData?.getData('text/plain');
  if (!text) return;
  const parsed = parsePastedTable(text);
  if (!parsed.length) return;
  event.preventDefault();

  const startRow = activeCell.value.row;
  const startCol = columns.value.indexOf(activeCell.value.col);
  if (startCol < 0) return;

  let issues = 0;
  parsed.forEach((cells, r) => cells.forEach((raw, c) => {
    const columnName = columns.value[startCol + c];
    if (columnName && !applyValueToCell(startRow + r, columnName, raw)) issues++;
  }));
  if (issues) toast.warning(t('tableDetail.batchPasteIssues', { count: issues }));
}

function isInlineEditing(rowIndex: number, columnName: string): boolean {
  return inlineEdit.value?.addr.row === rowIndex && inlineEdit.value.addr.col === columnName;
}

function startInlineEdit(rowIndex: number, columnName: string) {
  if (!batchMode.value) return;
  if (isColumnReadOnly(columnName)) {
    toast.warning(t('tableDetail.batchReadOnly'));
    return;
  }
  const value = displayCellValue(rowIndex, columnName);
  inlineValue.value = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  inlineEdit.value = { addr: { row: rowIndex, col: columnName }, value: inlineValue.value };
  activeCell.value = { row: rowIndex, col: columnName };
  selectionEnd.value = null;
  nextTick(() => {
    inlineInputRef.value?.focus();
    inlineInputRef.value?.select();
  });
}

function commitInlineEdit() {
  const edit = inlineEdit.value;
  if (!edit) return;
  inlineEdit.value = null;
  applyValueToCell(edit.addr.row, edit.addr.col, inlineValue.value);
}

function cancelInlineEdit() {
  inlineEdit.value = null;
}

/** Delete / Backspace 把选中矩形区域置为 NULL（不可空列会被跳过） */
function handleGridKeydown(event: KeyboardEvent) {
  if (!batchMode.value || inlineEdit.value) return;
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  const bounds = selectionBounds();
  if (!bounds) return;
  event.preventDefault();
  let issues = 0;
  for (let row = bounds.minRow; row <= bounds.maxRow; row++) {
    for (let col = bounds.minCol; col <= bounds.maxCol; col++) {
      const columnName = columns.value[col];
      if (columnName && !applyValueToCell(row, columnName, 'NULL')) issues++;
    }
  }
  if (issues) toast.warning(t('tableDetail.batchPasteIssues', { count: issues }));
}

function describeRow(rowIndex: number): string {
  const keys = columns2.value
    .filter((c: any) => c.isPrimary)
    .map((c: any) => `${c.name}=${toDisplayValue(rowObject(rowIndex)[c.name], columnMap.value[c.name])}`);
  return keys.length ? keys.join(', ') : `${t('tableDetail.batchRow')} ${rowIndex + 1}`;
}

async function discardPending() {
  const confirmed = await modal.confirm(t('tableDetail.batchDiscardConfirm'));
  if (confirmed) clearPending();
}

/**
 * 交互上一次提交：更新逐行走 updateData（复用已有的主键 WHERE 契约），
 * 新增走 importData（服务端按方言 bulkInsert），每 500 行一批。
 * 部分失败时只保留失败项，避免重试重复写入已成功的批次。
 */
async function savePending() {
  if (!connectionId.value || !hasPendingChanges.value) return;
  saving.value = true;
  const failures: string[] = [];
  const failedUpdates = new Set<number>();
  const failedInserts = new Set<number>();
  const whereColumns = columns2.value.length
    ? columns2.value as ColumnEntity[]
    : columns.value.map(name => columnMap.value[name]!);
  try {
    for (const update of pendingUpdates.value.values()) {
      const where = buildRowWhere(update.original, whereColumns);
      if (!where || !Object.keys(where).length) {
        failures.push(describeRow(update.rowIndex));
        failedUpdates.add(update.rowIndex);
        continue;
      }
      try {
        const resp: any = await databaseService.updateData(
          connectionId.value, database.value, table.value, update.values, where
        );
        if (resp?.ret !== 0) throw new Error(resp?.msg || 'update failed');
      } catch {
        failures.push(describeRow(update.rowIndex));
        failedUpdates.add(update.rowIndex);
      }
    }

    for (let i = 0; i < pendingInserts.value.length; i += 500) {
      const batchItems = pendingInserts.value.slice(i, i + 500);
      try {
        const resp: any = await databaseService.importData(
          connectionId.value, database.value, table.value, batchItems.map(item => item.values)
        );
        if (resp?.ret !== 0) throw new Error(resp?.msg || 'insert failed');
      } catch {
        failures.push(`insert ${i + 1}-${i + batchItems.length}`);
        batchItems.forEach((_, offset) => failedInserts.add(i + offset));
      }
    }

    if (failures.length) {
      const remaining = new Map<number, BatchUpdate>();
      for (const index of failedUpdates) {
        const update = pendingUpdates.value.get(index);
        if (update) remaining.set(index, update);
      }
      pendingUpdates.value = remaining;
      pendingInserts.value = pendingInserts.value.filter((_, index) => failedInserts.has(index));
      await modal.error(t('tableDetail.batchPartialFailure', { count: failures.length }));
    } else {
      toast.success(t('tableDetail.batchSaved'));
      clearPending();
      loadData(page.value);
      loadStructure();
    }
  } finally {
    saving.value = false;
  }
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

/* 批量编辑 */
.batch-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 12px;
  background-color: var(--dbt-editorGroupHeader-tabsBackground, rgba(255, 255, 255, 0.04));
  border-bottom: 1px solid var(--dbt-panel-border);
}
.batch-pending {
  color: var(--dbt-inputValidation-warningForeground, #d7ba7d);
  font-size: 12px;
}
.batch-hint {
  color: var(--dbt-descriptionForeground);
  font-size: 12px;
}
.grid-surface {
  outline: none;
}
.grid-surface .data-table td {
  position: relative;
}
.grid-surface .data-table td.cell-selected {
  outline: 2px solid var(--dbt-focusBorder, #007fd4);
  outline-offset: -2px;
  background-color: var(--dbt-list-activeSelectionBackground, rgba(38, 79, 120, 0.45));
}
.grid-surface .data-table td.cell-dirty {
  color: var(--dbt-inputValidation-warningForeground, #d7ba7d);
  font-weight: 600;
}
.grid-surface .data-table td.cell-readonly {
  opacity: 0.7;
}
.dirty-marker {
  margin-right: 4px;
  font-size: 10px;
}
.inline-cell-input {
  width: 100%;
  min-width: 80px;
  max-width: 320px;
  padding: 2px 4px;
  background: var(--dbt-input-background);
  color: var(--dbt-input-foreground);
  border: 1px solid var(--dbt-focusBorder, #007fd4);
  border-radius: 3px;
  font-size: 12px;
}
.preview-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
}
.preview-dialog {
  width: min(880px, 92vw);
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  background: var(--dbt-editor-background, #1e1e1e);
  color: var(--dbt-foreground, #ccc);
  border: 1px solid var(--dbt-panel-border);
  border-radius: 6px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
}
.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--dbt-panel-border);
}
.preview-close {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.preview-body {
  flex: 1;
  overflow: auto;
  padding: 12px 14px;
}
.preview-section {
  margin-bottom: 14px;
}
.preview-section h6 {
  margin: 0 0 8px;
  font-size: 13px;
}
.preview-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.preview-table th,
.preview-table td {
  padding: 4px 8px;
  border: 1px solid var(--dbt-panel-border);
  text-align: left;
  word-break: break-all;
}
.preview-table th {
  background: var(--dbt-editorGroupHeader-tabsBackground);
  font-weight: 600;
}
.preview-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 14px;
  border-top: 1px solid var(--dbt-panel-border);
}
.preview-footer .btn-primary {
  background-color: var(--dbt-button-background, #0e639c);
  color: var(--dbt-button-foreground, #fff);
}
</style>
