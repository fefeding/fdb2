<template>
  <div class="data-import-export">
    <div class="import-export-header">
      <div class="header-title">
        <i class="bi bi-arrow-left-right"></i>
        <span>{{ $t('importExport.title') }}</span>
      </div>
      <div class="header-tabs">
        <button 
          class="tab-btn"
          :class="{ active: activeTab === 'import' }"
          @click="activeTab = 'import'"
        >
          <i class="bi bi-download"></i>
          <span>{{ $t('importExport.dataImport') }}</span>
        </button>
        <button 
          class="tab-btn"
          :class="{ active: activeTab === 'export' }"
          @click="activeTab = 'export'"
        >
          <i class="bi bi-upload"></i>
          <span>{{ $t('importExport.dataExport') }}</span>
        </button>
      </div>
    </div>

    <div class="import-export-content">
      <!-- 数据导入 -->
      <div class="import-section" v-if="activeTab === 'import'">
        <div class="step-indicator">
          <div class="step" :class="{ active: currentStep >= 1, completed: currentStep > 1 }">
            <span class="step-number">1</span>
            <span class="step-title">{{ $t('importExport.stepSelectFile') }}</span>
          </div>
          <div class="step" :class="{ active: currentStep >= 2, completed: currentStep > 2 }">
            <span class="step-number">2</span>
            <span class="step-title">{{ $t('importExport.stepConfigOptions') }}</span>
          </div>
          <div class="step" :class="{ active: currentStep >= 3, completed: currentStep > 3 }">
            <span class="step-number">3</span>
            <span class="step-title">{{ $t('importExport.stepPreviewData') }}</span>
          </div>
          <div class="step" :class="{ active: currentStep >= 4 }">
            <span class="step-number">4</span>
            <span class="step-title">{{ $t('importExport.stepExecuteImport') }}</span>
          </div>
        </div>

        <!-- 步骤1: 选择文件 -->
        <div class="step-content" v-if="currentStep === 1">
          <div class="file-upload-area" :class="{ 'drag-over': isDragOver }" 
               @drop="handleDrop" 
               @dragover.prevent="isDragOver = true" 
               @dragleave="isDragOver = false">
            <div class="upload-icon">
              <i class="bi bi-cloud-upload"></i>
            </div>
            <h3>{{ $t('importExport.dragFileHere') }}</h3>
            <p>{{ $t('importExport.supportedFormats') }}</p>
            <input type="file" ref="fileInput" @change="handleFileSelect" accept=".csv,.xlsx,.json" hidden>
            <button class="btn-select-file" @click="fileInput?.click()">
              <i class="bi bi-folder2-open"></i>
              <span>{{ $t('importExport.selectFile') }}</span>
            </button>
          </div>
          
          <div class="selected-files" v-if="selectedFiles.length > 0">
            <h4>{{ $t('importExport.selectedFiles') }}</h4>
            <div class="file-list">
              <div class="file-item" v-for="(file, index) in selectedFiles" :key="index">
                <div class="file-icon">
                  <i :class="getFileIcon(file.name)"></i>
                </div>
                <div class="file-info">
                  <div class="file-name">{{ file.name }}</div>
                  <div class="file-size">{{ formatFileSize(file.size) }}</div>
                </div>
                <button class="btn-remove-file" @click="removeFile(index)">
                  <i class="bi bi-x"></i>
                </button>
              </div>
            </div>
            <button class="btn-next" @click="nextStep" :disabled="selectedFiles.length === 0">
              {{ $t('importExport.nextStep') }}
              <i class="bi bi-arrow-right"></i>
            </button>
          </div>
        </div>

        <!-- 步骤2: 配置选项 -->
        <div class="step-content" v-if="currentStep === 2">
          <div class="config-form">
            <div class="form-section">
              <h4>{{ $t('importExport.targetTableConfig') }}</h4>
              <div class="form-grid">
                <div class="form-group">
                  <label>{{ $t('importExport.databaseConnection') }}</label>
                  <select v-model="importConfig.connectionId" @change="loadImportDatabases" class="form-input">
                    <option value="">{{ $t('importExport.selectConnection') }}</option>
                    <option v-for="connection in connections" :key="connection.id" :value="connection.id">
                      {{ connection.name }}
                    </option>
                  </select>
                </div>
                <div class="form-group">
                  <label>{{ $t('importExport.database') }}</label>
                  <select v-model="importConfig.database" class="form-input" :disabled="!importConfig.connectionId">
                    <option value="">{{ $t('importExport.selectDatabase') }}</option>
                    <option v-for="db in importDatabases" :key="db" :value="db">{{ db }}</option>
                  </select>
                </div>
                <div class="form-group">
                  <label>{{ $t('importExport.targetTable') }}</label>
                  <select v-model="importConfig.tableName" class="form-input" :disabled="!importConfig.connectionId">
                    <option value="">{{ $t('importExport.selectTable') }}</option>
                    <option v-for="table in tables" :key="table" :value="table">
                      {{ table }}
                    </option>
                  </select>
                </div>
                <div class="form-group" v-if="importConfig.mode === 'update'">
                  <label>{{ $t('importExport.keyColumn') }}</label>
                  <select v-model="importConfig.keyColumn" class="form-input">
                    <option value="">{{ $t('importExport.selectKeyColumn') }}</option>
                    <option v-for="column in importKeyColumns" :key="column" :value="column">
                      {{ column }}
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <div class="form-section">
              <h4>{{ $t('importExport.importOptions') }}</h4>
              <div class="form-grid">
                <div class="form-group">
                  <label>{{ $t('importExport.importMode') }}</label>
                  <select v-model="importConfig.mode" class="form-input">
                    <option value="insert">{{ $t('importExport.modeInsert') }}</option>
                    <option value="replace">{{ $t('importExport.modeReplace') }}</option>
                    <option value="update">{{ $t('importExport.modeUpdate') }}</option>
                    <option value="append">{{ $t('importExport.modeAppend') }}</option>
                  </select>
                </div>
                <div class="form-group">
                  <label>{{ $t('importExport.encodingFormat') }}</label>
                  <select v-model="importConfig.encoding" class="form-input">
                    <option value="utf-8">UTF-8</option>
                    <option value="gbk">GBK</option>
                    <option value="latin1">Latin1</option>
                  </select>
                </div>
              </div>
            </div>

            <div class="form-section">
              <h4>{{ $t('importExport.csvExcelOptions') }}</h4>
              <div class="form-grid">
                <div class="form-group">
                  <label>{{ $t('importExport.delimiter') }}</label>
                  <select v-model="importConfig.delimiter" class="form-input">
                    <option value=",">{{ $t('importExport.comma') }}</option>
                    <option value=";">{{ $t('importExport.semicolon') }}</option>
                    <option value="\t">{{ $t('importExport.tab') }}</option>
                    <option value="|">{{ $t('importExport.pipe') }}</option>
                  </select>
                </div>
                <div class="form-group">
                  <label>{{ $t('importExport.firstRowHeader') }}</label>
                  <div class="checkbox-group">
                    <input type="checkbox" id="hasHeader" v-model="importConfig.hasHeader">
                    <label for="hasHeader">{{ $t('importExport.firstRowIsHeader') }}</label>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="step-actions">
            <button class="btn-prev" @click="prevStep">
              <i class="bi bi-arrow-left"></i>
              {{ $t('importExport.prevStep') }}
            </button>
            <button class="btn-next" @click="nextStep" :disabled="!isConfigValid">
              {{ $t('importExport.nextStep') }}
              <i class="bi bi-arrow-right"></i>
            </button>
          </div>
        </div>

        <!-- 步骤3: 预览数据 -->
        <div class="step-content" v-if="currentStep === 3">
          <div class="preview-section">
            <div class="preview-header">
              <h4>{{ $t('importExport.dataPreview') }}</h4>
              <div class="preview-info">
                <span>{{ $t('importExport.showFirstNRows', { n: previewData.length }) }}</span>
                <button class="btn-load-more" @click="loadPreviewData" v-if="hasMoreData">
                  {{ $t('importExport.loadMore') }}
                </button>
              </div>
            </div>
            
            <div class="preview-table-wrapper">
              <table class="preview-table">
                <thead>
                  <tr>
                    <th v-for="column in previewColumns" :key="column">
                      {{ column }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, index) in previewData" :key="index">
                    <td v-for="column in previewColumns" :key="column">
                      {{ row[column] }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="step-actions">
            <button class="btn-prev" @click="prevStep">
              <i class="bi bi-arrow-left"></i>
              {{ $t('importExport.prevStep') }}
            </button>
            <button class="btn-next" @click="nextStep">
              {{ $t('importExport.nextStep') }}
              <i class="bi bi-arrow-right"></i>
            </button>
          </div>
        </div>

        <!-- 步骤4: 执行导入 -->
        <div class="step-content" v-if="currentStep === 4">
          <div class="import-progress">
            <div class="progress-header">
              <h4>{{ $t('importExport.importingData') }}</h4>
              <div class="progress-stats">
                <span>{{ importProgress.current }} / {{ importProgress.total }}</span>
                <span>{{ Math.round((importProgress.current / importProgress.total) * 100) }}%</span>
              </div>
            </div>
            
            <div class="progress-bar">
              <div class="progress-fill" :style="{ width: (importProgress.current / importProgress.total) * 100 + '%' }"></div>
            </div>
            
            <div class="progress-details" v-if="importProgress.message">
              <p>{{ importProgress.message }}</p>
            </div>
            
            <div class="import-result" v-if="importComplete">
              <div class="result-icon">
                <i class="bi bi-check-circle"></i>
              </div>
              <h5>{{ $t('importExport.importComplete') }}</h5>
              <p>{{ $t('importExport.importResultStats', { success: importResult.success, failed: importResult.failed }) }}</p>
              <button class="btn-view-details" @click="showImportDetails = true">
                {{ $t('importExport.viewDetails') }}
              </button>
            </div>
          </div>

          <div class="step-actions" v-if="importComplete">
            <button class="btn-new-import" @click="resetImport">
              <i class="bi bi-plus-circle"></i>
              {{ $t('importExport.newImport') }}
            </button>
          </div>
        </div>
      </div>

      <!-- 数据导出 -->
      <div class="export-section" v-if="activeTab === 'export'">
        <div class="export-form">
          <div class="form-section">
            <h4>{{ $t('importExport.dataSourceConfig') }}</h4>
            <div class="form-grid">
              <div class="form-group">
                <label>{{ $t('importExport.databaseConnection') }}</label>
                <select v-model="exportConfig.connectionId" @change="loadExportDatabases" class="form-input">
                  <option value="">{{ $t('importExport.selectConnection') }}</option>
                  <option v-for="connection in connections" :key="connection.id" :value="connection.id">
                    {{ connection.name }}
                  </option>
                </select>
              </div>
              <div class="form-group">
                <label>{{ $t('importExport.database') }}</label>
                <select v-model="exportConfig.database" @change="loadExportTables" class="form-input" :disabled="!exportConfig.connectionId">
                  <option value="">{{ $t('importExport.selectDatabase') }}</option>
                  <option v-for="db in exportDatabases" :key="db" :value="db">{{ db }}</option>
                </select>
              </div>
              <div class="form-group">
                <label>{{ $t('importExport.tableName') }}</label>
                <select v-model="exportConfig.tableName" class="form-input" :disabled="!exportConfig.database">
                  <option value="">{{ $t('importExport.selectTable') }}</option>
                  <option v-for="table in exportTables" :key="table" :value="table">
                    {{ table }}
                  </option>
                </select>
              </div>
            </div>
          </div>

          <div class="form-section">
            <h4>{{ $t('importExport.exportOptions') }}</h4>
            <div class="form-grid">
              <div class="form-group">
                <label>{{ $t('importExport.exportFormat') }}</label>
                <select v-model="exportConfig.format" class="form-input">
                  <option value="csv">CSV</option>
                  <option value="xlsx">Excel</option>
                  <option value="json">JSON</option>
                  <option value="sql">SQL</option>
                </select>
              </div>
              <div class="form-group">
                <label>{{ $t('importExport.encodingFormat') }}</label>
                <select v-model="exportConfig.encoding" class="form-input">
                  <option value="utf-8">UTF-8</option>
                  <option value="gbk">GBK</option>
                </select>
              </div>
            </div>
          </div>

          <div class="form-section">
            <h4>{{ $t('importExport.dataFilter') }}</h4>
            <div class="form-group">
              <label>{{ $t('importExport.whereCondition') }}</label>
              <textarea 
                v-model="exportConfig.whereCondition" 
                class="form-textarea" 
                :placeholder="$t('importExport.wherePlaceholder')"
                rows="3"
              ></textarea>
            </div>
            <div class="form-grid">
              <div class="form-group">
                <label>{{ $t('importExport.limitRows') }}</label>
                <input type="number" v-model="exportConfig.limit" class="form-input" :placeholder="$t('importExport.limitPlaceholder')">
              </div>
              <div class="form-group">
                <label>{{ $t('importExport.orderByField') }}</label>
                <input type="text" v-model="exportConfig.orderBy" class="form-input" :placeholder="$t('importExport.orderByPlaceholder')">
              </div>
            </div>
          </div>

          <div class="form-section">
            <h4>{{ $t('importExport.columnSelection') }}</h4>
            <div class="columns-selection">
              <div class="selection-header">
                <div class="checkbox-group">
                  <input type="checkbox" id="selectAll" v-model="selectAllColumns" @change="toggleAllColumns">
                  <label for="selectAll">{{ $t('importExport.selectAll') }}</label>
                </div>
                <span>{{ $t('importExport.columnsSelected', { selected: selectedColumns.length, total: availableColumns.length }) }}</span>
              </div>
              <div class="columns-grid">
                <div class="column-item" v-for="column in availableColumns" :key="column">
                  <div class="checkbox-group">
                    <input 
                      type="checkbox" 
                      :id="column" 
                      :value="column"
                      v-model="selectedColumns"
                    >
                    <label :for="column">{{ column }}</label>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="export-actions">
            <button class="btn-preview" @click="previewExport" :disabled="!isExportConfigValid">
              <i class="bi bi-eye"></i>
              {{ $t('importExport.previewDataBtn') }}
            </button>
            <button class="btn-export" @click="startExport" :disabled="!isExportConfigValid || isExporting">
              <i class="bi bi-download" v-if="!isExporting"></i>
              <i class="bi bi-arrow-clockwise spin" v-if="isExporting"></i>
              <span v-if="!isExporting">{{ $t('importExport.startExport') }}</span>
              <span v-if="isExporting">{{ $t('common.exporting') }}</span>
            </button>
          </div>
          <ExportProgress v-if="isExporting" :client-side="true" :seconds="exportSeconds" />
        </div>

        <!-- 导出预览 -->
        <div class="export-preview" v-if="exportPreview.length > 0">
          <div class="preview-header">
            <h4>{{ $t('importExport.exportPreview') }}</h4>
            <div class="preview-info">
              <span>{{ $t('importExport.totalRecordsCount', { count: exportTotalCount }) }}</span>
              <button class="btn-close-preview" @click="closePreview">
                <i class="bi bi-x"></i>
              </button>
            </div>
          </div>
          
          <div class="preview-table-wrapper">
            <table class="preview-table">
              <thead>
                <tr>
                  <th v-for="column in selectedColumns" :key="column">
                    {{ column }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, index) in exportPreview" :key="index">
                  <td v-for="column in selectedColumns" :key="column">
                    {{ row[column] }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ConnectionService, DatabaseService } from '@/service/database';
import type { ConnectionEntity } from '@/typings/database';
import { exportDataToCSV, exportDataToJSON, exportDataToExcel, exportDataToSQL } from '../utils/export';
import ExportProgress from './export-progress.vue';
import { readExcel, decodeBook } from '@/utils/xlsx';
import { toast } from '@/utils/toast';
import { modal } from '@/utils/modal';

const { t } = useI18n();

// 可选：从工作台打开时带入当前连接，免去重复选择
const props = defineProps<{ initialConnectionId?: string }>();

const connectionService = new ConnectionService();
const databaseService = new DatabaseService();

// 响应式数据
const activeTab = ref('import');
const currentStep = ref(1);
const selectedFiles = ref<File[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const isDragOver = ref(false);
const connections = ref<ConnectionEntity[]>([]);
const tables = ref<string[]>([]);
const importDatabases = ref<string[]>([]);
const importKeyColumns = ref<string[]>([]);
const exportDatabases = ref<string[]>([]);
const exportTables = ref<string[]>([]);

// 导入配置
const importConfig = ref({
  connectionId: '',
  database: '',
  tableName: '',
  mode: 'insert',
  encoding: 'utf-8',
  delimiter: ',',
  hasHeader: true,
  keyColumn: ''
});

// 导出配置
const exportConfig = ref({
  connectionId: '',
  database: '',
  tableName: '',
  format: 'csv',
  encoding: 'utf-8',
  whereCondition: '',
  limit: 0,
  orderBy: ''
});

// 预览数据
const previewData = ref<any[]>([]);
const previewColumns = ref<string[]>([]);
const hasMoreData = ref(false);

// 导入进度
const importProgress = ref({
  current: 0,
  total: 0,
  message: '',
  status: 'pending' // pending, processing, completed, error
});

const importComplete = ref(false);
const importResult = ref({
  success: 0,
  failed: 0,
  errors: [] as string[]
});

// 导出进度
const exportProgress = ref({
  current: 0,
  total: 0,
  message: '',
  status: 'pending'
});

const exportComplete = ref(false);
const exportResult = ref({
  success: 0,
  failed: 0,
  fileUrl: ''
});

// 导出相关
const availableColumns = ref<string[]>([]);
const selectedColumns = ref<string[]>([]);
const exportPreview = ref<any[]>([]);
const exportTotalCount = ref(0);
const isExporting = ref(false);
const exportSeconds = ref(0);
let exportClock: ReturnType<typeof setInterval> | null = null;
onUnmounted(() => {
  if (exportClock) clearInterval(exportClock);
  exportClock = null;
});
const showImportDetails = ref(false);
const showExportDetails = ref(false);

// 计算属性
const selectAllColumns = computed({
  get: () => selectedColumns.value.length === availableColumns.value.length && availableColumns.value.length > 0,
  set: (value: boolean) => {
    if (value) {
      selectedColumns.value = [...availableColumns.value];
    } else {
      selectedColumns.value = [];
    }
  }
});

const isConfigValid = computed(() => {
  return Boolean(
    importConfig.value.connectionId &&
    importConfig.value.tableName &&
    selectedFiles.value.length > 0 &&
    (importConfig.value.mode !== 'update' || importConfig.value.keyColumn)
  );
});

const isExportConfigValid = computed(() => {
  return exportConfig.value.connectionId && 
         exportConfig.value.tableName && 
         selectedColumns.value.length > 0;
});

// 方法
async function loadConnections() {
  try {
    const response = await connectionService.getAllConnections();
    connections.value = response || [];
  } catch (error) {
    console.error('加载连接失败:', error);
    const errorMessage = error instanceof Error ? error.message : t('importExport.unknownError');
    toast.error(t('importExport.loadConnectionFailed', { msg: errorMessage }));
  }
}

async function loadImportDatabases() {
  const connectionId = importConfig.value.connectionId;
  importConfig.value.tableName = '';
  importConfig.value.keyColumn = '';
  importKeyColumns.value = [];
  tables.value = [];
  if (!connectionId) return;
  try {
    const res = await databaseService.getDatabases(connectionId);
    importDatabases.value = (res?.data || []) as string[];
    importConfig.value.database = importDatabases.value[0] || '';
    if (importConfig.value.database) await loadTablesFor(connectionId, importConfig.value.database);
  } catch (error) {
    console.error('加载数据库列表失败:', error);
    toast.error(t('importExport.loadConnectionFailed', { msg: error instanceof Error ? error.message : '' }));
  }
}

async function loadTablesFor(connectionId: string, database: string, target = tables) {
  if (!connectionId || !database) {
    target.value = [];
    return;
  }
  try {
    const res = await databaseService.getTables(connectionId, database);
    target.value = ((res?.data || []) as any[]).map((t: any) => t.name).filter(Boolean);
  } catch (error) {
    console.error('加载表列表失败:', error);
    target.value = [];
  }
}

async function loadExportDatabases() {
  const connectionId = exportConfig.value.connectionId;
  exportDatabases.value = [];
  exportTables.value = [];
  exportConfig.value.database = '';
  exportConfig.value.tableName = '';
  availableColumns.value = [];
  selectedColumns.value = [];
  if (!connectionId) return;
  try {
    const res = await databaseService.getDatabases(connectionId);
    if (exportConfig.value.connectionId !== connectionId) return;
    exportDatabases.value = (res?.data || []) as string[];
    exportConfig.value.database = exportDatabases.value[0] || '';
    if (exportConfig.value.database) await loadExportTables();
  } catch (error) {
    console.error('加载导出数据库列表失败:', error);
    toast.error(t('importExport.loadConnectionFailed', { msg: error instanceof Error ? error.message : '' }));
  }
}

async function loadExportTables() {
  const connectionId = exportConfig.value.connectionId;
  const database = exportConfig.value.database;
  exportTables.value = [];
  exportConfig.value.tableName = '';
  availableColumns.value = [];
  selectedColumns.value = [];
  await loadTablesFor(connectionId, database, exportTables);
}

// 选中导出表后读取真实列，供列筛选使用
watch(() => exportConfig.value.tableName, async (tableName) => {
  if (!tableName) return;
  try {
    const res = await databaseService.getTableInfo(
      exportConfig.value.connectionId,
      exportConfig.value.database,
      tableName
    );
    const cols = (res?.data?.columns || []) as any[];
    availableColumns.value = cols.map((c) => c.name);
    selectedColumns.value = [...availableColumns.value];
  } catch (error) {
    console.error('加载列信息失败:', error);
  }
});

// 选中导入表后读取真实列，供更新模式的键列选择使用
watch(() => importConfig.value.tableName, async (tableName) => {
  importConfig.value.keyColumn = '';
  importKeyColumns.value = [];
  if (!tableName || !importConfig.value.connectionId || !importConfig.value.database) return;
  try {
    const res = await databaseService.getTableInfo(
      importConfig.value.connectionId,
      importConfig.value.database,
      tableName
    );
    if (importConfig.value.tableName !== tableName) return;
    const cols = (res?.data?.columns || []) as any[];
    importKeyColumns.value = cols.map((c) => c.name).filter(Boolean);
    const primaryColumn = cols.find((c) => c.isPrimary)?.name;
    if (primaryColumn && importKeyColumns.value.includes(primaryColumn)) {
      importConfig.value.keyColumn = primaryColumn;
    }
  } catch (error) {
    console.error('加载导入表列信息失败:', error);
  }
});

function handleFileSelect(event: Event) {
  const files = (event.target as HTMLInputElement).files;
  if (files) {
    selectedFiles.value = Array.from(files);
  }
}

function handleDrop(event: DragEvent) {
  event.preventDefault();
  isDragOver.value = false;
  
  const files = event.dataTransfer?.files;
  if (files) {
    selectedFiles.value = Array.from(files);
  }
}

function removeFile(index: number) {
  selectedFiles.value.splice(index, 1);
}

function getFileIcon(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'csv': return 'bi-file-earmark-spreadsheet';
    case 'xlsx': return 'bi-file-earmark-excel';
    case 'json': return 'bi-file-earmark-code';
    default: return 'bi-file-earmark';
  }
}

// 文件解析方法
async function parseCSVFile(file: File): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const lines = content.split('\n').filter(line => line.trim());
        const delimiter = importConfig.value.delimiter;
        const hasHeader = importConfig.value.hasHeader;
        
        const data: any[] = [];
        let headers: string[] = [];
        
        if (hasHeader && lines.length > 0 && lines[0]) {
          headers = lines[0].split(delimiter).map(header => header.trim().replace(/^"|"$/g, ''));
          lines.slice(1).forEach(line => {
            const values = line.split(delimiter).map(value => value.trim().replace(/^"|"$/g, ''));
            const row: any = {};
            headers.forEach((header, index) => {
              row[header] = values[index] || '';
            });
            data.push(row);
          });
        } else {
          lines.forEach(line => {
            const values = line.split(delimiter).map(value => value.trim().replace(/^"|"$/g, ''));
            const row: any = {};
            values.forEach((value, index) => {
              row[t('importExport.columnPrefix', { n: index + 1 })] = value;
            });
            data.push(row);
          });
        }
        
        resolve(data);
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = reject;
    reader.readAsText(file, importConfig.value.encoding);
  });
}

async function parseExcelFile(file: File): Promise<any[]> {
  try {
    const book = await readExcel(file);
    const decoded = decodeBook(book);
    if (decoded.sheets.length > 0) {
      // 提取第一个工作表的数据
      const sheet = decoded.sheets[0];
      const data: any[] = [];
      const headers = Object.values(sheet.cols || {});
      
      sheet.data.forEach(row => {
        const formattedRow: any = {};
        Object.keys(row).forEach(key => {
          const colIndex = parseInt(key.replace(/[^0-9]/g, ''));
          const header = headers[colIndex];
          if (header !== undefined) {
            formattedRow[header] = row[key];
          }
        });
        data.push(formattedRow);
      });
      
      return data;
    }
    return [];
  } catch (error) {
    console.error('解析Excel文件失败:', error);
    toast.error(t('importExport.parseExcelFailed', { msg: error instanceof Error ? error.message : t('common.unknown') }));
    return [];
  }
}

async function parseJSONFile(file: File): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const data = JSON.parse(content);
        resolve(Array.isArray(data) ? data : [data]);
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = reject;
    reader.readAsText(file, 'utf-8');
  });
}

async function parseFile(file: File): Promise<any[]> {
  const fileName = file.name.toLowerCase();
  
  try {
    if (fileName.endsWith('.csv')) {
      return await parseCSVFile(file);
    } else if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls')) {
      return await parseExcelFile(file);
    } else if (fileName.endsWith('.json')) {
      return await parseJSONFile(file);
    } else {
      throw new Error(t('importExport.unsupportedFileFormat'));
    }
  } catch (error) {
    console.error('解析文件失败:', error);
    toast.error(t('importExport.parseFileFailed', { msg: error instanceof Error ? error.message : t('common.unknown') }));
    return [];
  }
}

// 开始导入
async function startImport() {
  if (selectedFiles.value.length === 0 || !importConfig.value.connectionId || !importConfig.value.tableName) {
    toast.error(t('importExport.selectFileAndConfig'));
    return;
  }

  const mode = importConfig.value.mode;
  if (mode === 'update' && !importConfig.value.keyColumn) {
    toast.warning(t('importExport.selectKeyColumnFirst'));
    return;
  }

  try {
    const file = selectedFiles.value[0];
    if (!file) {
      toast.error(t('importExport.pleaseSelectFile'));
      return;
    }
    const data = await parseFile(file);
    const connectionId = importConfig.value.connectionId;
    const database = importConfig.value.database;
    const table = importConfig.value.tableName;

    importProgress.value.total = data.length;
    importProgress.value.current = 0;
    importProgress.value.message = t('importExport.preparingImport');
    importProgress.value.status = 'processing';
    importComplete.value = false;
    importResult.value = { success: 0, failed: 0, errors: [] };

    if (mode === 'replace') {
      const confirmed = await modal.confirm(t('importExport.confirmReplace', { table }));
      if (!confirmed) {
        currentStep.value = 3;
        return;
      }
      importProgress.value.message = t('explorer.truncatingTable', { name: table });
      const truncateResp = await databaseService.truncateTable(connectionId, database, table);
      if (truncateResp?.ret !== undefined && truncateResp.ret !== 0) {
        throw new Error(truncateResp?.msg || t('explorer.truncateTableFailed'));
      }
    }

    if (mode === 'update') {
      const keyColumn = importConfig.value.keyColumn;
      for (let i = 0; i < data.length; i++) {
        const row = data[i];
        const keyValue = row?.[keyColumn];
        if (keyValue === undefined || keyValue === null || String(keyValue).trim() === '') {
          importResult.value.failed++;
          importResult.value.errors.push(t('importExport.skipEmptyKey', { n: i + 1, column: keyColumn }));
        } else {
          try {
            const where = { [keyColumn]: keyValue };
            const rowData = { ...row };
            const resp = await databaseService.updateData(connectionId, database, table, rowData, where);
            if (resp?.ret !== undefined && resp.ret !== 0) {
              importResult.value.failed++;
              importResult.value.errors.push(t('importExport.rowError', { n: i + 1, msg: resp?.msg || t('importExport.updateFailed') }));
            } else {
              importResult.value.success++;
            }
          } catch (error: any) {
            importResult.value.failed++;
            importResult.value.errors.push(t('importExport.rowError', { n: i + 1, msg: error?.msg || error?.message || error || t('importExport.updateFailed') }));
          }
        }
        importProgress.value.current = i + 1;
        importProgress.value.message = t('importExport.importingRecord', { n: importProgress.value.current });
      }
    } else {
      // 分批提交：服务端按方言 bulkInsert，避免单次请求过大
      const batchSize = 500;
      for (let i = 0; i < data.length; i += batchSize) {
        const batch = data.slice(i, i + batchSize);
        try {
          const resp = await databaseService.importData(connectionId, database, table, batch);
          importResult.value.success += resp?.data?.imported ?? batch.length;
        } catch (error: any) {
          importResult.value.failed += batch.length;
          importResult.value.errors.push(t('importExport.rowRangeError', { start: i + 1, end: i + batch.length, msg: error?.msg || error?.message || error }));
        }
        importProgress.value.current = Math.min(data.length, i + batch.length);
        importProgress.value.message = t('importExport.importingRecord', { n: importProgress.value.current });
      }
    }

    importProgress.value.status = importResult.value.failed > 0 ? 'error' : 'completed';
    importComplete.value = true;
    importProgress.value.message = t('importExport.importDone');
    const toastMessage = t('importExport.importSuccessToast', { success: importResult.value.success, failed: importResult.value.failed });
    if (importResult.value.failed > 0) {
      toast.warning(toastMessage);
    } else {
      toast.success(toastMessage);
    }
  } catch (error) {
    importProgress.value.status = 'error';
    importProgress.value.message = t('importExport.importFailedMsg');
    toast.error(t('importExport.importFailedToast', { msg: error instanceof Error ? error.message : t('common.unknown') }));
  }
}

// 加载预览数据
async function loadPreviewData() {
  if (selectedFiles.value.length === 0) return;
  
  try {
    const file = selectedFiles.value[0];
    const data = await parseFile(file);
    
    // 只显示前100行作为预览
    const previewCount = 100;
    previewData.value = data.slice(0, previewCount);
    hasMoreData.value = data.length > previewCount;
    
    // 提取列名
    if (previewData.value.length > 0) {
      previewColumns.value = Object.keys(previewData.value[0]);
    } else {
      previewColumns.value = [];
    }
  } catch (error) {
    console.error('加载预览数据失败:', error);
    toast.error(t('importExport.loadPreviewFailed', { msg: error instanceof Error ? error.message : t('common.unknown') }));
  }
}

function formatFileSize(bytes: number): string {
  const sizes = ['B', 'KB', 'MB', 'GB'];
  if (bytes === 0) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return Math.round(bytes / Math.pow(1024, i) * 100) / 100 + ' ' + sizes[i];
}

function nextStep() {
  if (currentStep.value === 2) {
    loadPreviewData();
  } else if (currentStep.value === 3) {
    startImport();
  }
  currentStep.value++;
}

function prevStep() {
  currentStep.value--;
}


/** 把 getTableData 的 { data: any[], total } 结果转换为对象数组，供导出工具使用 */
function rowsToObjects(res: any): { columns: string[]; rows: any[] } {
  const rawRows = Array.isArray(res?.data) ? res.data : [];
  const rows = rawRows.filter((row: any): row is Record<string, any> =>
    row !== null && typeof row === 'object' && !Array.isArray(row)
  );
  const firstRowColumns = rows.length > 0 ? Object.keys(rows[0]) : [];
  const columns = firstRowColumns.length > 0 ? firstRowColumns : [...availableColumns.value];
  return { columns, rows };
}

async function fetchExportRows(pageSize: number) {
  return await databaseService.getTableData(
    exportConfig.value.connectionId,
    exportConfig.value.database,
    exportConfig.value.tableName,
    1,
    pageSize,
    exportConfig.value.whereCondition || undefined,
    exportConfig.value.orderBy || undefined
  );
}

async function previewExport() {
  if (!exportConfig.value.connectionId || !exportConfig.value.database || !exportConfig.value.tableName) return;
  try {
    const resp = await fetchExportRows(100);
    const { rows } = rowsToObjects(resp?.data);
    exportPreview.value = rows;
    exportTotalCount.value = resp?.data?.total ?? rows.length;
  } catch (error) {
    console.error('预览导出数据失败:', error);
    toast.error(t('importExport.loadPreviewFailed', { msg: error instanceof Error ? error.message : '' }));
  }
}

async function startExport() {
  if (!exportConfig.value.connectionId || !exportConfig.value.database || !exportConfig.value.tableName) {
    toast.error(t('importExport.selectConnectionDatabaseTable'));
    return;
  }

  isExporting.value = true;
  const startedAt = Date.now();
  exportSeconds.value = 0;
  exportClock = setInterval(() => {
    exportSeconds.value = Math.floor((Date.now() - startedAt) / 1000);
  }, 500);

  try {
    const limit = exportConfig.value.limit > 0 ? exportConfig.value.limit : 10000;
    const resp = await fetchExportRows(limit);
    let { columns, rows } = rowsToObjects(resp?.data);
    // 只导出用户勾选的列
    if (selectedColumns.value.length > 0) {
      columns = columns.filter((c) => selectedColumns.value.includes(c));
      rows = rows.map((row: any) => {
        const picked: Record<string, any> = {};
        columns.forEach((c) => { picked[c] = row[c]; });
        return picked;
      });
    }
    const filename = `${exportConfig.value.tableName}_${new Date().getTime()}`;
    switch (exportConfig.value.format) {
      case 'json':
        await exportDataToJSON(rows, filename + '.json');
        break;
      case 'xlsx':
        await exportDataToExcel(rows, {}, filename + '.xlsx');
        break;
      case 'sql':
        await exportDataToSQL(rows, exportConfig.value.tableName, {}, filename + '.sql');
        break;
      default:
        await exportDataToCSV(rows, {}, filename + '.csv');
    }
    toast.success(t('importExport.exportRowsSuccess', { n: rows.length }));
  } catch (error) {
    console.error('导出失败:', error);
    toast.error(t('importExport.exportFailed', { msg: error instanceof Error ? error.message : String(error) }));
  } finally {
    if (exportClock) clearInterval(exportClock);
    exportClock = null;
    isExporting.value = false;
  }
}

function generateExportContent(): string {
  // 模拟生成导出内容
  const data = [
    { id: 1, name: '张三', email: 'zhangsan@example.com' },
    { id: 2, name: '李四', email: 'lisi@example.com' },
    { id: 3, name: '王五', email: 'wangwu@example.com' }
  ];
  
  switch (exportConfig.value.format) {
    case 'csv':
      return 'id,name,email\n' + 
             data.map(row => `${row.id},${row.name},${row.email}`).join('\n');
    case 'json':
      return JSON.stringify(data, null, 2);
    case 'sql':
      return `INSERT INTO ${exportConfig.value.tableName} (id, name, email) VALUES\n` +
             data.map(row => `(${row.id}, '${row.name}', '${row.email}')`).join(',\n') + ';';
    default:
      return '';
  }
}

function getContentType(format: string): string {
  switch (format) {
    case 'csv': return 'text/csv';
    case 'json': return 'application/json';
    case 'sql': return 'text/sql';
    default: return 'application/octet-stream';
  }
}

function toggleAllColumns() {
  if (selectAllColumns.value) {
    selectedColumns.value = [...availableColumns.value];
  } else {
    selectedColumns.value = [];
  }
}

function closePreview() {
  exportPreview.value = [];
}

function resetImport() {
  currentStep.value = 1;
  selectedFiles.value = [];
  importComplete.value = false;
  importProgress.value = {
    current: 0,
    total: 0,
    message: '',
    status: 'pending'
  };
}

// 生命周期
onMounted(async () => {
  await loadConnections();
  if (props.initialConnectionId) {
    importConfig.value.connectionId = props.initialConnectionId;
    exportConfig.value.connectionId = props.initialConnectionId;
    await loadImportDatabases();
    await loadExportDatabases();
  }
});
</script>

<style scoped>
.data-import-export {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
  border-radius: 12px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  overflow: hidden;
}

.import-export-header {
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

.header-tabs {
  display: flex;
  gap: 0.5rem;
}

.tab-btn {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem 1.5rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-darker-color);
  cursor: pointer;
  transition: all 0.2s ease;
}

.tab-btn:hover {
  background: var(--db-bg-soft);
}

.tab-btn.active {
  background: var(--db-primary-color);
  color: var(--db-on-accent);
  border-color: transparent;
}

.import-export-content {
  flex: 1;
  overflow-y: auto;
  padding: 1.5rem;
}

/* 步骤指示器 */
.step-indicator {
  display: flex;
  justify-content: space-between;
  margin-bottom: 3rem;
  position: relative;
}

.step-indicator::before {
  content: '';
  position: absolute;
  top: 20px;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--db-border-gray);
  z-index: 1;
}

.step {
  display: flex;
  flex-direction: column;
  align-items: center;
  position: relative;
  z-index: 2;
}

.step-number {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--db-surface);
  border: 2px solid var(--db-border-gray);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  color: var(--db-darker-color);
  margin-bottom: 0.5rem;
  transition: all 0.3s ease;
}

.step.active .step-number {
  border-color: #667eea;
  color: #667eea;
  box-shadow: 0 0 0 4px rgba(102, 126, 234, 0.1);
}

.step.completed .step-number {
  background: var(--db-accent-color);
  border-color: #10b981;
  color: var(--db-on-accent);
}

.step-title {
  font-size: 0.875rem;
  color: var(--db-darker-color);
  font-weight: 500;
}

.step.active .step-title {
  color: var(--db-dark-color);
  font-weight: 600;
}

.step.completed .step-title {
  color: #10b981;
}

/* 步骤内容 */
.step-content {
  min-height: 400px;
}

/* 文件上传区域 */
.file-upload-area {
  border: 2px dashed var(--db-border-light);
  border-radius: 8px;
  padding: 2rem 1.5rem;
  text-align: center;
  transition: all 0.3s ease;
  cursor: pointer;
}

.file-upload-area:hover,
.file-upload-area.drag-over {
  border-color: #667eea;
  background: rgba(102, 126, 234, 0.05);
}

.upload-icon {
  font-size: 3rem;
  color: #667eea;
  margin-bottom: 1rem;
}

.file-upload-area h3 {
  font-size: 1.25rem;
  color: var(--db-dark-color);
  margin-bottom: 0.5rem;
}

.file-upload-area p {
  color: var(--db-darker-color);
  margin-bottom: 1.5rem;
}

.btn-select-file {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem 1.5rem;
  background: var(--db-primary-color);
  color: var(--db-on-accent);
  border: none;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-select-file:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
}

.selected-files {
  margin-top: 2rem;
}

.selected-files h4 {
  font-size: 1rem;
  color: var(--db-dark-color);
  margin-bottom: 1rem;
}

.file-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-bottom: 1.5rem;
}

.file-item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 1rem;
  background: var(--db-light-color);
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
}

.file-icon {
  color: #667eea;
  font-size: 1.25rem;
}

.file-info {
  flex: 1;
}

.file-name {
  font-weight: 500;
  color: var(--db-dark-color);
}

.file-size {
  font-size: 0.875rem;
  color: var(--db-darker-color);
}

.btn-remove-file {
  background: none;
  border: none;
  color: #ef4444;
  cursor: pointer;
  padding: 0.25rem;
  border-radius: 4px;
  transition: all 0.2s ease;
}

.btn-remove-file:hover {
  background: var(--db-danger-bg);
}

/* 表单样式 */
.config-form,
.export-form {
  max-width: 800px;
}

.form-section {
  margin-bottom: 2rem;
}

.form-section h4 {
  font-size: 1.125rem;
  color: var(--db-dark-color);
  margin-bottom: 1rem;
  padding-bottom: 0.5rem;
  border-bottom: 2px solid var(--db-bg-soft);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 1rem;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.form-group label {
  font-weight: 500;
  color: var(--db-text-body);
  font-size: 0.875rem;
}

.form-input,
.form-textarea {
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

.checkbox-group {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.checkbox-group input[type="checkbox"] {
  width: 16px;
  height: 16px;
  accent-color: #667eea;
}

.checkbox-group label {
  cursor: pointer;
  user-select: none;
}

/* 步骤操作按钮 */
.step-actions {
  display: flex;
  justify-content: space-between;
  margin-top: 2rem;
  padding-top: 2rem;
  border-top: 1px solid var(--db-border-gray);
}

.btn-prev,
.btn-next {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem 1.5rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-text-body);
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-prev:hover,
.btn-next:hover:not(:disabled) {
  background: var(--db-bg-soft);
  transform: translateY(-1px);
}

.btn-next:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-next:not(:disabled) {
  background: var(--db-primary-color);
  color: var(--db-on-accent);
  border: none;
}

/* 预览表格 */
.preview-section {
  margin-bottom: 2rem;
}

.preview-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.preview-header h4 {
  font-size: 1.125rem;
  color: var(--db-dark-color);
  margin: 0;
}

.preview-info {
  display: flex;
  align-items: center;
  gap: 1rem;
  font-size: 0.875rem;
  color: var(--db-darker-color);
}

.btn-load-more {
  padding: 0.25rem 0.75rem;
  background: #667eea;
  color: var(--db-on-accent);
  border: none;
  border-radius: 4px;
  font-size: 0.75rem;
  cursor: pointer;
}

.preview-table-wrapper {
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  overflow: hidden;
  max-height: 300px;
  overflow-y: auto;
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
  border-bottom: 2px solid var(--db-border-gray);
  position: sticky;
  top: 0;
  z-index: 1;
}

.preview-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--db-bg-soft);
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-table tr:hover {
  background: var(--db-bg-soft3);
}

/* 导入进度 */
.import-progress {
  max-width: 600px;
  margin: 0 auto;
  text-align: center;
}

.progress-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.progress-header h4 {
  font-size: 1.25rem;
  color: var(--db-dark-color);
  margin: 0;
}

.progress-stats {
  font-size: 0.875rem;
  color: var(--db-darker-color);
}

.progress-bar {
  width: 100%;
  height: 12px;
  background: var(--db-bg-soft);
  border-radius: 6px;
  overflow: hidden;
  margin-bottom: 1rem;
}

.progress-fill {
  height: 100%;
  background: var(--db-primary-color);
  transition: width 0.3s ease;
}

.progress-details p {
  color: var(--db-darker-color);
  font-size: 0.875rem;
  margin: 0 0 1rem 0;
}

.import-result {
  padding: 1.5rem;
  background: linear-gradient(135deg, var(--db-success-bg) 0%, var(--db-success-bg) 100%);
  border: 1px solid var(--db-success-bg);
  border-radius: 8px;
  margin-top: 1.5rem;
}

.result-icon {
  width: 60px;
  height: 60px;
  background: var(--db-accent-color);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 1.5rem;
  margin: 0 auto 1rem;
}

.import-result h5 {
  font-size: 1.25rem;
  color: var(--db-success-fg);
  margin-bottom: 0.5rem;
}

.import-result p {
  color: var(--db-success-fg);
  margin-bottom: 1.5rem;
}

.btn-view-details {
  padding: 0.75rem 1.5rem;
  background: var(--db-surface);
  color: #10b981;
  border: 1px solid #10b981;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-view-details:hover {
  background: #10b981;
  color: var(--db-on-accent);
}

.btn-new-import {
  padding: 0.75rem 1.5rem;
  background: var(--db-primary-color);
  color: var(--db-on-accent);
  border: none;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s ease;
  margin: 0 auto;
}

.btn-new-import:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);
}

/* 列选择 */
.columns-selection {
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  padding: 1rem;
}

.selection-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--db-bg-soft);
}

.columns-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 0.5rem;
}

.column-item {
  padding: 0.5rem;
  border: 1px solid var(--db-bg-soft);
  border-radius: 6px;
  transition: all 0.2s ease;
}

.column-item:hover {
  background: var(--db-bg-soft3);
}

/* 导出操作 */
.export-actions {
  display: flex;
  gap: 1rem;
  margin-top: 2rem;
  padding-top: 2rem;
  border-top: 1px solid var(--db-border-gray);
}

.btn-preview,
.btn-export {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem 1.5rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-text-body);
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-preview:hover:not(:disabled) {
  background: var(--db-bg-soft);
  border-color: #667eea;
  color: #667eea;
}

.btn-export {
  background: var(--db-accent-color);
  color: var(--db-on-accent);
  border: none;
}

.btn-export:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(16, 185, 129, 0.3);
}

.btn-preview:disabled,
.btn-export:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.btn-close-preview {
  background: none;
  border: none;
  color: var(--db-darker-color);
  cursor: pointer;
  padding: 0.25rem;
  border-radius: 4px;
  transition: all 0.2s ease;
}

.btn-close-preview:hover {
  background: var(--db-bg-soft);
  color: var(--db-text-body);
}

.export-preview {
  margin-top: 2rem;
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  overflow: hidden;
}

/* 响应式设计 */
@media (max-width: 768px) {
  .import-export-content {
    padding: 1rem;
  }
  
  .step-indicator {
    flex-direction: column;
    gap: 1rem;
    margin-bottom: 2rem;
  }
  
  .step-indicator::before {
    display: none;
  }
  
  .step {
    flex-direction: row;
    justify-content: flex-start;
    gap: 1rem;
  }
  
  .form-grid {
    grid-template-columns: 1fr;
  }
  
  .step-actions {
    flex-direction: column;
    gap: 1rem;
  }
  
  .export-actions {
    flex-direction: column;
  }
  
  .columns-grid {
    grid-template-columns: 1fr;
  }
  
  .preview-header {
    flex-direction: column;
    gap: 0.5rem;
    align-items: stretch;
  }
}
</style>