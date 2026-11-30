<template>
  <div class="table-data-grid">
    <!-- 批量编辑工具条 -->
    <div v-if="!isDocDb && hasPendingChanges" class="batch-toolbar d-flex align-items-center gap-2 px-3 py-1">
      <i class="bi bi-exclamation-circle"></i>
      <span class="small flex-grow-1">{{ $t('tableDetail.batchPending', { updates: updateCount, inserts: insertCount }) }}</span>
      <button class="btn btn-sm btn-primary" :disabled="saving" @click="openPreview">
        <i class="bi bi-check2"></i> {{ $t('tableDetail.batchPreview') }}
      </button>
      <button class="btn btn-sm btn-outline-secondary" :disabled="saving" @click="discardPending">
        {{ $t('tableDetail.batchDiscard') }}
      </button>
    </div>

    <div class="data-grid-wrapper" ref="gridWrapperRef" tabindex="0"
         @paste="handlePaste" @keydown="handleGridKeydown">
      <DataGrid
        :data="displayRows"
        :columns="gridColumns"
        :is-loading="loading"
        :total-pages="totalPages"
        :current-page="currentPage"
        :sort-field="sortField"
        :sort-order="sortOrder"
        :show-pagination="false"
        @page-changed="handlePageChange"
        @sort-changed="handleSortChange"
        @cell-clicked="handleCellClick"
      >
        <!-- 为操作列定义 slot -->
        <template #actions="{ row, index }">
          <div class="btn-group btn-group-sm">
            <button v-if="index < tableData.length" class="btn btn-outline-primary btn-sm" @click.stop="emits('edit-row', row)">
              <i class="bi bi-pencil"></i>
            </button>
            <button v-if="index < tableData.length" class="btn btn-outline-danger btn-sm" @click.stop="emits('delete-row', row)">
              <i class="bi bi-trash"></i>
            </button>
            <button v-else class="btn btn-outline-danger btn-sm" @click.stop="removeInsertRow(index)" :title="$t('common.delete')">
              <i class="bi bi-trash"></i>
            </button>
          </div>
        </template>

        <!-- 为每一列定义 header slot，以显示类型和主键图标 -->
        <template v-for="column in props.columns" :key="column.name + '_header'" #[column.name+`_header`]>
            <div class="column-header-custom" @click="handleSortChange({field: column.name, order: sortField === column.name ? (sortOrder === 'ASC' ? 'DESC' : (sortOrder === 'DESC' ? '' : 'ASC')) : 'ASC'})" :title="column.comment || column.name">
                <div class="header-main">
                    <span class="column-name">{{ column.name }}</span>
                    <span v-if="column.isPrimary" class="column-key text-primary ms-1" :title="$t('tableDetail.primaryKeyHeader')">
                        <i class="bi bi-key-fill"></i>
                    </span>
                    <span class="sort-icon ms-1">
                        <i v-if="sortField === column.name && sortOrder === 'ASC'" class="bi bi-caret-up-fill"></i>
                        <i v-else-if="sortField === column.name && sortOrder === 'DESC'" class="bi bi-caret-down-fill"></i>
                        <i v-else class="bi bi-caret-up text-muted opacity-50"></i>
                    </span>
                </div>
                <div class="header-sub">
                    <small class="text-muted column-type">{{ column.type }}</small>
                    <small v-if="column.comment" class="text-muted column-comment ms-1">- {{ column.comment }}</small>
                </div>
            </div>
        </template>

        <!-- 自定义单元格渲染：支持选中、双击编辑、脏标记 -->
        <template v-for="column in props.columns" :key="column.name" #[column.name]="{ row, index }">
          <input
            v-if="isInlineEditing(index, column.name)"
            ref="inlineInputRef"
            v-model="inlineValue"
            class="form-control form-control-sm inline-cell-input"
            @click.stop
            @keydown.enter.prevent="commitInlineEdit"
            @keydown.esc.prevent="cancelInlineEdit"
            @blur="commitInlineEdit"
          />
          <div
            v-else
            class="cell-value"
            :class="{
              'cell-selected': isCellSelected(index, column.name),
              'cell-dirty': isCellDirty(index, column.name),
              'cell-readonly': isColumnReadOnly(column)
            }"
            :title="toDisplayValue(displayCellValue(index, column), column)"
            @dblclick.stop="startInlineEdit(index, column.name)"
          >
            <i v-if="isCellDirty(index, column.name)" class="bi bi-pencil-square dirty-marker"></i>
            {{ toDisplayValue(displayCellValue(index, column), column) }}
          </div>
        </template>

        <!-- 空状态插槽 -->
        <template #footer v-if="!loading && displayRows.length === 0">
          <tr>
            <td :colspan="gridColumns.length" class="text-center py-5">
                <div class="empty-state">
                    <i class="bi bi-inbox fs-1 text-muted"></i>
                    <p class="mt-2 text-muted">{{ $t('tableDetail.noDataInTable') }}</p>
                </div>
            </td>
          </tr>
        </template>
      </DataGrid>
    </div>

    <!-- 底部状态栏：总记录数 + 翻页 + Page size 合并为一行 -->
    <div class="grid-footer-bar mt-2 d-flex justify-content-between align-items-center px-3">
        <div class="pagination-info text-muted small">
            {{ $t('common.totalRecords', { count: total }) }}
            <span v-if="!isDocDb" class="ms-2 batch-hint">{{ $t('tableDetail.batchHint') }}</span>
        </div>
        <div class="footer-pagination flex-grow-1 d-flex justify-content-center">
            <Pagination
                :current-page="currentPage"
                :total-pages="totalPages"
                @page-changed="handlePageChange"
            />
        </div>
        <div class="page-size-selector d-flex align-items-center">
            <label class="small text-muted me-2">{{ $t('common.pageSizeLabel') }}</label>
            <select class="form-select form-select-sm" v-model="pageSize" @change="handlePageSizeChange" style="width: 80px;">
                <option :value="10">10</option>
                <option :value="20">20</option>
                <option :value="50">50</option>
                <option :value="100">100</option>
            </select>
        </div>
    </div>

    <!-- 批量修改预览 -->
    <div class="modal fade" :class="{ show: previewVisible }" :style="{ display: previewVisible ? 'block' : 'none' }">
      <div class="modal-dialog modal-lg modal-dialog-scrollable">
        <div class="modal-content">
          <div class="modal-header" style="padding: 15px;">
            <h5 class="modal-title"><i class="bi bi-list-check"></i> {{ $t('tableDetail.batchPreviewTitle') }}</h5>
            <button type="button" class="btn-close" @click="previewVisible = false"></button>
          </div>
          <div class="modal-body" style="padding: 15px;">
            <div v-if="updateCount" class="mb-3">
              <h6>{{ $t('tableDetail.batchUpdates', { count: updateCount }) }}</h6>
              <div class="table-responsive">
                <table class="table table-sm table-bordered">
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
                        <td class="text-muted">{{ toDisplayValue(update.original[col], columnMap[col]) }}</td>
                        <td class="fw-bold">{{ toDisplayValue(update.values[col], columnMap[col]) }}</td>
                      </tr>
                    </template>
                  </tbody>
                </table>
              </div>
            </div>
            <div v-if="insertCount">
              <h6>{{ $t('tableDetail.batchInserts', { count: insertCount }) }}</h6>
              <div class="table-responsive">
                <table class="table table-sm table-bordered">
                  <thead><tr><th>#</th><th v-for="column in props.columns" :key="column.name">{{ column.name }}</th></tr></thead>
                  <tbody>
                    <tr v-for="(insert, i) in pendingInserts" :key="insert.key">
                      <td>{{ i + 1 }}</td>
                      <td v-for="column in props.columns" :key="column.name">
                        {{ toDisplayValue(insert.values[column.name], column) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" @click="previewVisible = false">{{ $t('common.cancel') }}</button>
            <button class="btn btn-primary" :disabled="saving" @click="savePending">
              <span v-if="saving" class="spinner-border spinner-border-sm me-1"></span>
              {{ $t('common.save') }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, nextTick } from 'vue';
import { useI18n } from 'vue-i18n';
import DataGrid from '@/components/dataGrid/index.vue';
import Pagination from '@/components/dataGrid/pagination.vue';
import type { ConnectionEntity, TableEntity, ColumnEntity } from '@/typings/database';
import { DatabaseService } from '@/service/database';
import { toast } from '@/utils/toast';
import { modal } from '@/utils/modal';
import {
  parsePastedTable, coerceCellValue, isReadOnlyColumn, buildRowWhere, toDisplayValue, cellValuesEqual
} from '@/platform/database/utils/grid-batch';

type CellAddr = { row: number; col: string };
type PendingUpdate = { rowIndex: number; original: any; values: any; changed: Set<string> };
type PendingInsert = { key: number; values: any };

const { t } = useI18n();

const props = defineProps<{
  connection: ConnectionEntity | null;
  database: string;
  table: TableEntity | null;
  columns: ColumnEntity[];
}>();

const emits = defineEmits<{
  'edit-row': [row: any];
  'delete-row': [row: any];
}>();

const databaseService = new DatabaseService();

// 状态
const tableData = ref<any[]>([]);
const loading = ref(false);
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(50);
const sortField = ref('');
const sortOrder = ref(''); // ASC, DESC, ''

// 批量编辑状态
const gridWrapperRef = ref<HTMLElement | null>(null);
const inlineInputRef = ref<HTMLInputElement | null>(null);
const activeCell = ref<CellAddr | null>(null);
const selectionEnd = ref<CellAddr | null>(null);
const pendingUpdates = ref<Map<number, PendingUpdate>>(new Map());
const pendingInserts = ref<PendingInsert[]>([]);
const inlineEdit = ref<{ addr: CellAddr; value: string } | null>(null);
const inlineValue = ref('');
const previewVisible = ref(false);
const saving = ref(false);
let insertSeq = 0;

// 生成 sessionStorage 的 key，按连接+数据库+表隔离
function getSortStorageKey(): string {
  return `table_sort_${props.connection?.id || ''}_${props.database || ''}_${props.table?.name || ''}`;
}

// 从 sessionStorage 恢复排序状态
function restoreSortState() {
  if (!props.connection?.id || !props.database || !props.table?.name) return;
  try {
    const saved = sessionStorage.getItem(getSortStorageKey());
    if (saved) {
      const { field, order } = JSON.parse(saved);
      sortField.value = field || '';
      sortOrder.value = order || '';
    }
  } catch (e) {
    // 解析失败时忽略
  }
}

// 保存排序状态到 sessionStorage
function saveSortState() {
  if (!props.connection?.id || !props.database || !props.table?.name) return;
  sessionStorage.setItem(getSortStorageKey(), JSON.stringify({
    field: sortField.value,
    order: sortOrder.value
  }));
}

// 计算属性
const totalPages = computed(() => Math.ceil(total.value / pageSize.value) || 1);
const isDocDb = computed(() => /mongo/i.test(props.connection?.type || ''));
const displayRows = computed(() => [
  ...tableData.value,
  ...pendingInserts.value.map(insert => insert.values)
]);
const updateCount = computed(() => pendingUpdates.value.size);
const insertCount = computed(() => pendingInserts.value.length);
const hasPendingChanges = computed(() => updateCount.value + insertCount.value > 0);
const columnMap = computed<Record<string, ColumnEntity | undefined>>(
  () => Object.fromEntries(props.columns.map(col => [col.name, col]))
);

const gridColumns = computed(() => {
  const cols = props.columns.map(col => ({
    name: col.name,
    text: col.name,
    sortable: true
  }));

  // 添加操作列
  cols.push({
    name: 'actions',
    text: t('tableDetail.operationsHeader'),
    sortable: false,
    headerStyle: 'width: 100px;'
  } as any);

  return cols;
});

const updateList = computed(() => Array.from(pendingUpdates.value.values()).map(update => ({
  ...update,
  columns: Array.from(update.changed)
})));

function isColumnReadOnly(column: ColumnEntity | undefined): boolean {
  return !column || isDocDb.value || isReadOnlyColumn(column);
}

/** 未提交修改按表暂存，切到别的表再切回来不会静默丢失。 */
const pendingByTable = new Map<string, { updates: Map<number, PendingUpdate>; inserts: PendingInsert[] }>();
function getTableKey(): string {
  return `${props.connection?.id || ''}::${props.database || ''}::${props.table?.name || ''}`;
}
let currentTableKey = getTableKey();

function clearPending(forget = true) {
  if (forget) pendingByTable.delete(currentTableKey);
  pendingUpdates.value = new Map();
  pendingInserts.value = [];
  activeCell.value = null;
  selectionEnd.value = null;
  inlineEdit.value = null;
}

function getRowValues(rowIndex: number): any {
  if (rowIndex < tableData.value.length) {
    return pendingUpdates.value.get(rowIndex)?.values || tableData.value[rowIndex];
  }
  return pendingInserts.value[rowIndex - tableData.value.length]?.values || {};
}

function displayCellValue(rowIndex: number, column: ColumnEntity | undefined): any {
  return column ? getRowValues(rowIndex)?.[column.name] : undefined;
}

function isCellDirty(rowIndex: number, columnName: string): boolean {
  if (rowIndex >= tableData.value.length) {
    const value = pendingInserts.value[rowIndex - tableData.value.length]?.values?.[columnName];
    return value !== undefined && value !== null && value !== '';
  }
  return Boolean(pendingUpdates.value.get(rowIndex)?.changed.has(columnName));
}

function selectionBounds(): { minRow: number; maxRow: number; minCol: number; maxCol: number } | null {
  const start = activeCell.value;
  if (!start) return null;
  const end = selectionEnd.value || start;
  const startCol = props.columns.findIndex(col => col.name === start.col);
  const endCol = props.columns.findIndex(col => col.name === end.col);
  if (startCol < 0 || endCol < 0) return null;
  return {
    minRow: Math.min(start.row, end.row),
    maxRow: Math.max(start.row, end.row),
    minCol: Math.min(startCol, endCol),
    maxCol: Math.max(startCol, endCol)
  };
}

function isCellSelected(rowIndex: number, columnName: string): boolean {
  const bounds = selectionBounds();
  if (!bounds) return false;
  const colIndex = props.columns.findIndex(col => col.name === columnName);
  return rowIndex >= bounds.minRow && rowIndex <= bounds.maxRow &&
         colIndex >= bounds.minCol && colIndex <= bounds.maxCol;
}

function handleCellClick(payload: { row: number; rowIndex: number; column: ColumnEntity; event: MouseEvent }) {
  if (isDocDb.value || payload.column.name === 'actions') return;
  const addr = { row: payload.rowIndex, col: payload.column.name };
  if (payload.event?.shiftKey && activeCell.value) {
    selectionEnd.value = addr;
  } else {
    activeCell.value = addr;
    selectionEnd.value = null;
  }
  nextTick(() => gridWrapperRef.value?.focus({ preventScroll: true }));
}

function applyValueToCell(rowIndex: number, columnName: string, raw: string): boolean {
  const column = columnMap.value[columnName];
  if (!column || isColumnReadOnly(column)) return false;

  const coerced = coerceCellValue(raw, column);
  if (coerced.error) {
    toast.warning(t('tableDetail.batchInvalidValue', { column: columnName }));
    return false;
  }

  if (rowIndex >= tableData.value.length) {
    const offset = rowIndex - tableData.value.length;
    while (pendingInserts.value.length <= offset) {
      pendingInserts.value.push({ key: ++insertSeq, values: {} });
    }
    const insert = pendingInserts.value[offset];
    if (!insert) return false;
    insert.values[columnName] = coerced.value;
    return true;
  }

  const original = tableData.value[rowIndex];
  const unchanged = cellValuesEqual(original?.[columnName], coerced.value, column);
  if (unchanged && !pendingUpdates.value.get(rowIndex)?.changed.has(columnName)) {
    return true;
  }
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

function handlePaste(event: ClipboardEvent) {
  if (isDocDb.value || !activeCell.value || inlineEdit.value) return;
  const text = event.clipboardData?.getData('text/plain');
  if (!text) return;
  const rows = parsePastedTable(text);
  if (!rows.length) return;
  event.preventDefault();

  const startRow = activeCell.value.row;
  const startCol = props.columns.findIndex(col => col.name === activeCell.value?.col);
  if (startCol < 0) return;

  let issues = 0;
  rows.forEach((cells, r) => {
    cells.forEach((raw, c) => {
      const column = props.columns[startCol + c];
      if (!column) return;
      if (!applyValueToCell(startRow + r, column.name, raw)) issues++;
    });
  });
  if (issues) toast.warning(t('tableDetail.batchPasteIssues', { count: issues }));
}

function isInlineEditing(rowIndex: number, columnName: string): boolean {
  return inlineEdit.value?.addr.row === rowIndex && inlineEdit.value.addr.col === columnName;
}

function startInlineEdit(rowIndex: number, columnName: string) {
  if (isColumnReadOnly(columnMap.value[columnName])) {
    toast.warning(t('tableDetail.batchReadOnly'));
    return;
  }
  const value = displayCellValue(rowIndex, columnMap.value[columnName]);
  inlineValue.value = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  inlineEdit.value = { addr: { row: rowIndex, col: columnName }, value: inlineValue.value };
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

function handleGridKeydown(event: KeyboardEvent) {
  if (inlineEdit.value || isDocDb.value) return;
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  const bounds = selectionBounds();
  if (!bounds) return;
  event.preventDefault();
  let issues = 0;
  for (let row = bounds.minRow; row <= bounds.maxRow; row++) {
    for (let col = bounds.minCol; col <= bounds.maxCol; col++) {
      const column = props.columns[col];
      if (column && !applyValueToCell(row, column.name, 'NULL')) issues++;
    }
  }
  if (issues) toast.warning(t('tableDetail.batchPasteIssues', { count: issues }));
}

function removeInsertRow(index: number) {
  pendingInserts.value.splice(index - tableData.value.length, 1);
  if (!pendingInserts.value.length) activeCell.value = null;
}

function describeRow(rowIndex: number): string {
  const row = tableData.value[rowIndex];
  const keys = props.columns.filter(col => col.isPrimary).map(col => `${col.name}=${row?.[col.name]}`);
  return keys.length ? keys.join(', ') : `${t('tableDetail.batchRow')} ${rowIndex + 1}`;
}

async function discardPending() {
  const confirmed = await modal.confirm(t('tableDetail.batchDiscardConfirm'));
  if (confirmed) clearPending();
}

function openPreview() {
  if (!hasPendingChanges.value) return;
  previewVisible.value = true;
}

async function savePending() {
  const connectionId = props.connection?.id;
  if (!connectionId || !props.database || !props.table || !hasPendingChanges.value) return;
  saving.value = true;
  const failures: string[] = [];
  const failedUpdates = new Set<number>();
  const failedInserts = new Set<number>();
  try {
    for (const update of pendingUpdates.value.values()) {
      const where = buildRowWhere(update.original, props.columns);
      if (!where) {
        failures.push(describeRow(update.rowIndex));
        failedUpdates.add(update.rowIndex);
        continue;
      }
      try {
        const resp: any = await databaseService.updateData(
          connectionId, props.database, props.table.name, update.values, where
        );
        if (resp?.ret !== 0) {
          failures.push(describeRow(update.rowIndex));
          failedUpdates.add(update.rowIndex);
        }
      } catch (e) {
        failures.push(describeRow(update.rowIndex));
        failedUpdates.add(update.rowIndex);
      }
    }

    for (let i = 0; i < pendingInserts.value.length; i += 500) {
      const batchItems = pendingInserts.value.slice(i, i + 500);
      try {
        const resp: any = await databaseService.importData(
          connectionId, props.database, props.table.name, batchItems.map(item => item.values)
        );
        if (resp?.ret !== 0) {
          failures.push(`insert ${i + 1}-${i + batchItems.length}`);
          batchItems.forEach((_, offset) => failedInserts.add(i + offset));
        }
      } catch (e) {
        failures.push(`insert ${i + 1}-${i + batchItems.length}`);
        batchItems.forEach((_, offset) => failedInserts.add(i + offset));
      }
    }

    if (failures.length) {
      // 只保留失败项：否则重试会把已成功插入的批次再次写入。
      const remaining = new Map<number, PendingUpdate>();
      for (const index of failedUpdates) {
        const update = pendingUpdates.value.get(index);
        if (update) remaining.set(index, update);
      }
      pendingUpdates.value = remaining;
      pendingInserts.value = pendingInserts.value.filter((_, index) => failedInserts.has(index));
      await modal.error(t('tableDetail.batchPartialFailure', { count: failures.length }));
    } else {
      toast.success(t('tableDetail.batchSaved'));
      previewVisible.value = false;
      clearPending();
      await loadData();
    }
  } finally {
    saving.value = false;
  }
}

// 方法
async function loadData() {
  const connectionId = props.connection?.id;
  if (!connectionId || !props.database || !props.table) return;

  loading.value = true;
  try {
    let orderBy = '';
    if (sortField.value && sortOrder.value) {
      orderBy = `${sortField.value} ${sortOrder.value}`;
    }

    const result: any = await databaseService.getTableData(
      connectionId,
      props.database,
      props.table.name,
      currentPage.value,
      pageSize.value,
      undefined,
      orderBy
    );

    if (result.ret === 0) {
      tableData.value = result.data?.data || [];
      total.value = result.data?.total || 0;
    }
  } catch (error) {
    console.error('加载表数据失败:', error);
  } finally {
    loading.value = false;
  }
}

async function handlePageChange(page: number) {
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  currentPage.value = page;
  await loadData();
}

async function handlePageSizeChange() {
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  currentPage.value = 1;
  await loadData();
}

async function handleSortChange({ field, order }: { field: string, order: string }) {
  if (hasPendingChanges.value && !(await confirmDiscardOnNavigate())) return;
  sortField.value = field;
  sortOrder.value = order;
  saveSortState();
  currentPage.value = 1;
  await loadData();
}

async function confirmDiscardOnNavigate(): Promise<boolean> {
  const confirmed = await modal.confirm(t('tableDetail.batchDiscardOnNavigate'));
  if (confirmed) clearPending();
  return confirmed;
}

// 监听变化暴露刷新方法
defineExpose({
    refresh: loadData,
    clearPending
});

// 监听变化：切表时暂存未提交修改，切回来可继续编辑（不会静默丢失）
watch(() => [props.connection?.id, props.database, props.table?.name], () => {
  pendingByTable.set(currentTableKey, { updates: pendingUpdates.value, inserts: pendingInserts.value });
  currentTableKey = getTableKey();
  const saved = pendingByTable.get(currentTableKey);
  pendingUpdates.value = saved?.updates || new Map();
  pendingInserts.value = saved?.inserts || [];
  activeCell.value = null;
  selectionEnd.value = null;
  inlineEdit.value = null;
  currentPage.value = 1;
  sortField.value = '';
  sortOrder.value = '';
  restoreSortState(); // 尝试恢复当前表的排序状态
  loadData();
});

onMounted(() => {
  restoreSortState(); // 尝试恢复当前表的排序状态
  loadData();
});
</script>

<style scoped>
.table-data-grid {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.batch-toolbar {
  background: var(--db-bg-soft2, #fff3cd);
  border-bottom: 1px solid var(--db-border, #ffeeba);
  color: var(--db-text, #856404);
}

.batch-hint {
  font-size: 0.75rem;
}

.data-grid-wrapper {
  flex: 1;
  overflow: hidden;
  outline: none;
}

.column-header-custom {
    display: flex;
    flex-direction: column;
    cursor: pointer;
    user-select: none;
}

.header-main {
    display: flex;
    align-items: center;
}

.column-name {
    font-weight: 600;
}

.header-sub {
    display: flex;
    align-items: center;
    margin-top: 2px;
    max-width: 150px; /* 限制子标题区域的最大宽度 */
}

.column-type {
    font-size: 0.7rem;
    line-height: 1;
    flex-shrink: 0; /* 防止类型被压缩 */
}

.column-comment {
    font-size: 0.7rem;
    line-height: 1;
    opacity: 0.8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1; /* 允许注释占据剩余空间并截断 */
}

.cell-value {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-height: 1.25rem;
}

.cell-selected {
  outline: 2px solid var(--db-primary, #0d6efd);
  outline-offset: -2px;
  background: var(--db-bg-selected, rgba(13, 110, 253, 0.12));
}

.cell-dirty {
  color: var(--db-warning, #fd7e14);
  font-weight: 600;
}

.cell-readonly {
  opacity: 0.75;
}

.dirty-marker {
  margin-right: 4px;
  font-size: 0.7rem;
}

.inline-cell-input {
  min-width: 80px;
  max-width: 300px;
  padding: 0 4px;
  height: 1.75rem;
}

.grid-footer-bar {
    background: var(--db-bg-soft2);
    border-top: 1px solid var(--db-border);
    padding: 6px 12px;
}

.footer-pagination :deep(.pagination) {
    margin-bottom: 0;
}
</style>
