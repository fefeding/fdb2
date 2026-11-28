<template>
  <div class="structure-panel">
    <div class="toolbar">
      <div class="toolbar-title">
        结构：<strong>{{ table }}</strong>
        <span class="muted">（{{ database }}）</span>
      </div>
      <div class="toolbar-actions">
        <button class="btn btn-secondary" @click="load">{{ $t('common.refresh') }}</button>
        <button v-if="!isDocDb" class="btn btn-primary" @click="openTableEditor">{{ $t('vscodeTableStructure.editStructure') }}</button>
        <template v-if="isDocDb">
          <button class="btn btn-secondary" @click="showIndexForm = !showIndexForm">{{ $t('vscodeTableStructure.createIndex') }}</button>
        </template>
      </div>
    </div>

    <div v-if="showIndexForm" class="index-form">
      <div class="index-form-title">{{ $t('vscodeTableStructure.createIndex') }}</div>
      <label>{{ $t('tableDetail.indexNameOptional') }}<input v-model="newIndexName" class="form-input" placeholder="idx_example" /></label>
      <label>{{ $t('tableDetail.indexKeysLabel') }}<input v-model="newIndexKeys" class="form-input" placeholder='{"name": 1}' /></label>
      <label class="checkbox-line"><input v-model="newIndexUnique" type="checkbox" /> {{ $t('vscodeTableStructure.uniqueIndex') }}</label>
      <div class="index-form-actions">
        <button class="btn btn-primary" @click="createIndex">{{ $t('common.create') }}</button>
        <button class="btn btn-secondary" @click="showIndexForm = false">{{ $t('common.cancel') }}</button>
      </div>
      <div v-if="indexError" class="error">{{ indexError }}</div>
    </div>

    <div class="content" v-if="!loading">
      <div v-if="error" class="error">{{ error }}</div>

      <template v-else>
        <h3 class="section-title">列 (Columns)</h3>
        <div class="table-wrap" v-if="columns.length">
          <table class="data-table">
            <thead>
              <tr>
                <th>列名</th>
                <th>类型</th>
                <th>可空</th>
                <th>键</th>
                <th>默认值</th>
                <th>注释</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="col in columns" :key="col.name">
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
              <tr><th>索引名</th><th>类型</th><th>列</th><th>唯一</th><th v-if="isDocDb">{{ $t('common.operation') }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="idx in indexes" :key="idx.name">
                <td>{{ idx.name }}</td>
                <td>{{ idx.type }}</td>
                <td>{{ (idx.columns || []).join(', ') }}</td>
                <td>{{ idx.unique ? 'YES' : 'NO' }}</td>
                <td v-if="isDocDb">
                  <button
                    v-if="idx.name !== '_id_'"
                    class="btn btn-danger btn-sm"
                    @click="dropIndex(idx.name)"
                  >{{ $t('common.delete') }}</button>
                </td>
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
    </div>

    <div v-else class="loading">
      <div class="spinner"></div>
      <div>加载中...</div>
    </div>

    <TableEditor
      :visible="showTableEditor"
      :connection="editorConnection"
      :database="database"
      :table="editorTable"
      :columns="columns"
      mode="edit"
      @close="showTableEditor = false"
      @submit="handleTableSaved"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { getVSCodeBridge } from '../bridge';
import { isDocumentDb } from '@/typings/database-types';
import { toast } from '@/utils/toast';
import { modal } from '@/utils/modal';
import TableEditor from '@/platform/database/components/table-editor.vue';

const vscode = getVSCodeBridge();
const { t } = useI18n();

const connectionId = ref('');
const database = ref('');
const table = ref('');
const dbType = ref('');
const isDocDb = computed(() => isDocumentDb(dbType.value));

const columns = ref<any[]>([]);
const indexes = ref<any[]>([]);
const foreignKeys = ref<any[]>([]);
const loading = ref(false);
const error = ref('');

// 表结构编辑器（复用桌面端 DDL 引擎：前端只传目标态，后端 diff + 生成 + 执行）
const showTableEditor = ref(false);
const editorConnection = computed(() => ({
  id: connectionId.value,
  type: dbType.value,
  database: database.value,
  name: connectionId.value
}));
const editorTable = computed(() => ({ name: table.value, columns: columns.value } as any));

// MongoDB 索引表单
const showIndexForm = ref(false);
const newIndexName = ref('');
const newIndexKeys = ref('');
const newIndexUnique = ref(false);
const indexError = ref('');

let disposeMessageListener: (() => void) | undefined;

onMounted(() => {
  vscode.postMessage({ command: 'ready' });
  disposeMessageListener = vscode.onMessage((message: any) => {
    if (message.command === 'init') {
      connectionId.value = message.data.connectionId;
      database.value = message.data.database;
      table.value = message.data.table;
      dbType.value = message.data.type || '';
      load();
    } else if (message.command === 'tableInfo') {
      const info = message.data || {};
      columns.value = info.columns || [];
      indexes.value = info.indexes || [];
      foreignKeys.value = info.foreignKeys || [];
      loading.value = false;
      error.value = '';
    } else if (message.command === 'indexes') {
      indexes.value = message.data || [];
      error.value = '';
    } else if (message.command === 'documentSaved') {
      const res = message.data || {};
      if (res.ret === 0) {
        toast.success(res.msg || t('vscodeTableStructure.operationSuccess'));
        showIndexForm.value = false;
        newIndexName.value = '';
        newIndexKeys.value = '';
        indexError.value = '';
        load();
      } else {
        toast.error(res.msg || t('vscodeTableStructure.operationFailed'));
      }
    } else if (message.command === 'error') {
      loading.value = false;
      error.value = '加载失败: ' + message.data;
    }
  });
});

onUnmounted(() => disposeMessageListener?.());

function openTableEditor() {
  showTableEditor.value = true;
}

function handleTableSaved(result: any) {
  if (result?.success) {
    toast.success(t('databaseDetail.tableModifySuccess'));
    showTableEditor.value = false;
    load();
    vscode.postMessage({ command: 'refreshTree' });
  }
}

function createIndex() {
  let keys: any;
  try {
    keys = JSON.parse(newIndexKeys.value);
  } catch (e: any) {
    indexError.value = t('tableDetail.indexKeysInvalidJson', { message: e?.message || e });
    return;
  }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys) || Object.keys(keys).length === 0) {
    indexError.value = t('tableDetail.indexKeysMustBeObject');
    return;
  }
  indexError.value = '';
  vscode.postMessage({
    command: 'createIndex',
    data: {
      id: connectionId.value,
      database: database.value,
      table: table.value,
      keys,
      options: {
        ...(newIndexName.value ? { name: newIndexName.value } : {}),
        unique: newIndexUnique.value
      }
    }
  });
}

async function dropIndex(indexName: string) {
  const confirmed = await modal.confirm(t('tableDetail.confirmDeleteIndex', { name: indexName }));
  if (!confirmed) return;
  vscode.postMessage({
    command: 'dropIndex',
    data: { id: connectionId.value, database: database.value, table: table.value, indexName }
  });
}

function load() {
  if (!connectionId.value) return;
  loading.value = true;
  error.value = '';
  vscode.postMessage({
    command: 'getTableInfo',
    data: {
      id: connectionId.value,
      database: database.value,
      table: table.value
    }
  });
}

function formatValue(v: any) {
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}
</script>

<style scoped>
.structure-panel {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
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

.toolbar-actions {
  display: flex;
  gap: 8px;
}

.btn {
  padding: 5px 12px;
  border: none;
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
  background-color: var(--dbt-button-secondaryBackground);
  color: var(--dbt-button-secondaryForeground);
}

.btn-primary {
  background-color: var(--dbt-button-background);
  color: var(--dbt-button-foreground);
}

.btn-danger {
  background-color: var(--dbt-inputValidation-errorBackground, #5a1d1d);
  color: var(--dbt-inputValidation-errorForeground, #fff);
}

.btn-sm {
  padding: 2px 8px;
  font-size: 11px;
}

.index-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--dbt-panel-border);
}

.index-form-title {
  font-weight: 600;
}

.index-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}

.index-form label.checkbox-line {
  flex-direction: row;
  align-items: center;
  gap: 6px;
}

.form-input {
  padding: 5px 8px;
  border: 1px solid var(--dbt-input-border);
  background: var(--dbt-input-background);
  color: var(--dbt-input-foreground);
  border-radius: 4px;
  font-family: var(--dbt-editor-font-family, monospace);
}

.index-form-actions {
  display: flex;
  gap: 8px;
}

.content {
  flex: 1;
  overflow: auto;
  padding: 12px;
}

.section-title {
  font-size: 14px;
  font-weight: 600;
  margin: 18px 0 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--dbt-panel-border);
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

.empty {
  padding: 8px 0;
  color: var(--dbt-descriptionForeground);
  font-size: 12px;
}

.error {
  color: var(--dbt-errorForeground);
  padding: 12px;
}

.loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 50px;
  color: var(--dbt-descriptionForeground);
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
</style>
