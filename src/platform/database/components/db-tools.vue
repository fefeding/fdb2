<template>
  <div class="db-tools">
    <div class="tools-header">
      <h5 class="tools-title">
        <i class="bi bi-tools"></i>
        {{ $t('dbTools.title') }}
      </h5>
    </div>
    
    <div class="tools-content">
      <!-- 长时间工具执行的实时状态 -->
      <div v-if="activeTaskList.length" class="tool-running-banner" role="status" aria-live="polite">
        <div v-for="task in activeTaskList" :key="task.key" class="running-task">
          <span class="spinner-border spinner-border-sm me-2"></span>
          <div class="running-task-body">
            <div class="running-task-title">
              <strong>{{ task.label }}</strong>
              <span class="text-muted small ms-2">{{ $t('dbTools.elapsed') }} {{ task.elapsed }}s</span>
            </div>
            <div class="running-task-detail">{{ task.detail }}</div>
            <div v-if="typeof task.progress === 'number'" class="progress running-progress mt-1">
              <div class="progress-bar" :style="{ width: task.progress + '%' }"></div>
            </div>
          </div>
        </div>
      </div>

      <div v-for="section in toolSections" :key="section.titleKey" class="tool-section">
        <h6 class="section-title">
          <i :class="section.icon"></i>
          {{ $t(section.titleKey) }}
        </h6>
        <div class="tool-tiles">
          <button
            v-for="tool in section.tools"
            :key="tool.key"
            type="button"
            class="tool-tile"
            :class="{ active: selectedTool === tool.key }"
            :disabled="isBusy || (isRemoteProxyConnection && backupOnlyTools.includes(tool.key))"
            :title="isRemoteProxyConnection && backupOnlyTools.includes(tool.key) ? $t('dbTools.remoteBackupUnsupported') : undefined"
            @click="openTool(tool.key)"
          >
            <i :class="tool.icon"></i>
            <span class="tool-tile-label">{{ $t(tool.titleKey) }}</span>
            <span v-if="isToolBusy(tool.methodKey)" class="spinner-border spinner-border-sm ms-auto"></span>
            <i v-else-if="toolResults[tool.key]?.status === 'success'" class="bi bi-check-circle-fill text-success ms-auto"></i>
            <i v-else-if="toolResults[tool.key]?.status === 'error'" class="bi bi-x-circle-fill text-danger ms-auto"></i>
          </button>
        </div>
        <span v-if="isRemoteProxyConnection && section.key === 'backup'" class="text-muted small d-block mt-2">
          {{ $t('dbTools.remoteBackupUnsupported') }}
        </span>
      </div>
    </div>

    <!-- 每个工具独立的弹窗工作区：打开只做参数准备，执行需用户显式点击 -->
    <div v-if="selectedTool" class="tool-dialog-overlay" @click.self="!isBusy && closeTool()">
      <div
        class="tool-dialog"
        :class="{ 'tool-dialog-wide': selectedTool === 'sync' || selectedTool === 'schedule' }"
        role="dialog"
        aria-modal="true"
        :aria-label="getToolTitle(selectedTool)"
      >
        <div class="tool-dialog-header">
          <h6 class="tool-dialog-title">
            <i :class="getToolIcon(selectedTool)"></i>
            {{ getToolTitle(selectedTool) }}
          </h6>
          <span class="tool-dialog-db small text-muted text-truncate">{{ props.database || '—' }}</span>
          <button type="button" class="btn btn-sm btn-outline-secondary ms-auto" :disabled="isBusy" @click="closeTool">
            <i class="bi bi-x"></i> {{ $t('dbTools.closeBtn') }}
          </button>
        </div>

        <div class="tool-dialog-body">
          <!-- 备份数据库专属界面 -->
      <div v-if="selectedTool === 'backup'" class="tool-panel">
        <p class="small text-muted mb-3">
          {{ $t('dbTools.backupDatabase') }}：<code>{{ props.database || '—' }}</code>
        </p>
        <div class="recent-backups" v-if="backupFiles.length">
          <h6 class="small text-muted mb-2"><i class="bi bi-clock-history"></i> {{ $t('dbTools.recentBackups') }}</h6>
          <div class="list-group">
            <div v-for="file in backupFiles.slice(0, 8)" :key="file.path" class="list-group-item d-flex align-items-center gap-2 py-2 px-3">
              <i class="bi bi-file-earmark-text text-primary"></i>
              <span class="text-break flex-grow-1 small">{{ file.name }}</span>
              <span class="text-muted small text-nowrap">{{ formatSize(file.size) }}</span>
              <button v-if="isVscodeWebview()" type="button" class="btn btn-sm btn-outline-primary" @click="openResultFile(file.path)">
                {{ $t('dbTools.openResultFile') }}
              </button>
              <button v-if="isVscodeWebview()" type="button" class="btn btn-sm btn-outline-secondary" @click="revealResultFile(file.path)">
                {{ $t('dbTools.revealResultFile') }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 恢复数据库专属界面 -->
      <div v-else-if="selectedTool === 'restore'" class="tool-panel">
        <div class="mb-3">
          <label class="form-label">{{ $t('dbTools.restoreSourceLabel') }}</label>
          <select v-model="restoreSource" class="form-select">
            <option value="server">{{ $t('dbTools.restoreSourceServer') }}</option>
            <option v-if="canUseLocalFile" value="local">{{ $t('dbTools.restoreSourceLocal') }}</option>
          </select>
        </div>
        <template v-if="restoreSource === 'server'">
          <div class="mb-3">
            <label class="form-label">{{ $t('dbTools.restoreBackupFile') }}</label>
            <select v-model="selectedBackupPath" class="form-select">
              <option value="">{{ $t('dbTools.restoreChooseBackup') }}</option>
              <option v-for="file in backupFiles" :key="file.path" :value="file.path">
                {{ file.name }} ({{ formatSize(file.size) }})
              </option>
            </select>
            <div v-if="!backupFiles.length" class="form-text">{{ $t('dbTools.restoreNoBackups') }}</div>
          </div>
          <div class="mb-3">
            <label class="form-label">{{ $t('dbTools.restoreTablesLabel') }}</label>
            <div class="restore-table-list border rounded p-2">
              <div v-for="table in tables" :key="table.name" class="form-check">
                <input class="form-check-input" type="checkbox" :id="'restore-' + table.name"
                       :value="table.name" v-model="restoreTables">
                <label class="form-check-label" :for="'restore-' + table.name">{{ table.name }}</label>
              </div>
              <div v-if="!tables.length" class="text-muted small">{{ $t('dbTools.restoreNoTables') }}</div>
            </div>
            <div class="form-text">{{ $t('dbTools.restoreTablesHint') }}</div>
          </div>
          <div class="mb-3 form-check">
            <input type="checkbox" class="form-check-input" v-model="restoreOptions.dropExisting" id="dropExisting"
                   :disabled="!restoreTables.length">
            <label class="form-check-label" for="dropExisting">{{ $t('dbTools.dropExistingTable') }}</label>
          </div>
        </template>
        <template v-else>
          <div class="alert alert-warning small py-2">
            {{ $t('dbTools.restoreClientNotice') }}
            {{ $t('dbTools.restoreClientLimit') }}
          </div>
          <div class="mb-3">
            <input type="file" class="form-control" @change="handleFileSelect" accept=".sql,text/sql,text/plain">
          </div>
          <div v-if="selectedFile" class="alert alert-info small py-2">
            {{ $t('dbTools.selectedFile') }}{{ selectedFile.name }}
          </div>
        </template>
      </div>

      <!-- 定时备份专属界面 -->
      <div v-else-if="selectedTool === 'schedule'" class="tool-panel">
        <p class="small text-muted mb-3">{{ $t('dbTools.scheduleHint') }}</p>
        <div class="row g-2 align-items-end mb-3">
          <div class="col-auto">
            <label class="form-label" for="backupInterval">{{ $t('dbTools.intervalMinutes') }}</label>
            <input id="backupInterval" type="number" min="1" step="1" class="form-control" v-model.number="scheduleForm.intervalMinutes">
          </div>
          <div class="col-auto">
            <div class="form-check form-switch mb-2">
              <input class="form-check-input" type="checkbox" v-model="scheduleForm.enabled" id="backupScheduleEnabled">
              <label class="form-check-label" for="backupScheduleEnabled">{{ $t('common.enabled') }}</label>
            </div>
          </div>
          <div class="col-auto">
            <button type="button" class="btn btn-primary" :disabled="isBusy" @click="saveSchedule">{{ $t('dbTools.saveCurrentSchedule') }}</button>
          </div>
        </div>
        <table class="table table-sm" v-if="backupSchedules.length">
          <thead>
            <tr><th>{{ $t('dbTools.scheduleConnectionDatabase') }}</th><th>{{ $t('dbTools.scheduleInterval') }}</th><th>{{ $t('common.status') }}</th><th>{{ $t('dbTools.scheduleLastRun') }}</th><th>{{ $t('common.operation') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="s in backupSchedules" :key="s.id">
              <td><code>{{ s.connectionId }}</code> / {{ s.databaseName }}</td>
              <td>{{ $t('dbTools.minutes', { n: s.intervalMinutes }) }}</td>
              <td>{{ s.enabled ? $t('dbTools.scheduleEnabled') : $t('dbTools.scheduleDisabled') }}</td>
              <td>{{ s.lastRunAt ? new Date(s.lastRunAt).toLocaleString() : '—' }}</td>
              <td class="text-nowrap">
                <button class="btn btn-sm btn-outline-secondary me-1" :disabled="isBusy" @click="runScheduleNow(s)">{{ $t('dbTools.runNow') }}</button>
                <button class="btn btn-sm btn-outline-secondary me-1" :disabled="isBusy" @click="toggleSchedule(s)">{{ s.enabled ? $t('dbTools.disable') : $t('dbTools.enable') }}</button>
                <button class="btn btn-sm btn-outline-danger" :disabled="isBusy" @click="removeSchedule(s)">{{ $t('common.delete') }}</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="text-muted small">{{ $t('dbTools.noSchedule') }}</div>
      </div>

      <!-- 创建用户专属界面 -->
      <div v-else-if="selectedTool === 'createUser'" class="tool-panel">
        <p class="small text-muted mb-2">{{ $t('dbTools.createUserHint') }}</p>
        <div class="row g-3">
          <div class="col-md-6">
            <label class="form-label" for="newUserName">{{ $t('dbTools.usernameLabel') }}</label>
            <input id="newUserName" type="text" class="form-control" v-model="createUserForm.username" :placeholder="$t('dbTools.usernameLabel')">
          </div>
          <div class="col-md-6">
            <label class="form-label" for="newUserPassword">{{ $t('dbTools.passwordLabel') }}</label>
            <input id="newUserPassword" type="password" class="form-control" v-model="createUserForm.password" :placeholder="$t('dbTools.passwordLabel')">
          </div>
          <div class="col-md-6">
            <label class="form-label" for="newUserHost">{{ $t('dbTools.hostMySQLHint') }}</label>
            <input id="newUserHost" type="text" class="form-control" v-model="createUserForm.host" placeholder="%">
          </div>
          <div class="col-md-6">
            <label class="form-label" for="newUserRole">{{ $t('dbTools.roleOptional') }}</label>
            <input id="newUserRole" type="text" class="form-control" v-model="createUserForm.role" :placeholder="$t('dbTools.rolePlaceholder')">
          </div>
        </div>
      </div>

      <!-- 导出结构专属界面 -->
      <div v-else-if="selectedTool === 'exportStructure'" class="tool-panel">
        <p class="small text-muted mb-3">{{ $t('dbTools.exportHint') }}</p>
        <div class="mb-3">
          <label class="form-label">{{ $t('dbTools.exportScope') }}</label>
          <div class="d-flex flex-wrap gap-3">
            <div class="form-check">
              <input class="form-check-input" type="radio" name="exportScope" id="exportScopeAll" value="all" v-model="exportForm.scope">
              <label class="form-check-label" for="exportScopeAll">{{ $t('dbTools.exportScopeAll') }} <code>{{ props.database || '—' }}</code></label>
            </div>
            <div class="form-check">
              <input class="form-check-input" type="radio" name="exportScope" id="exportScopeTable" value="table" v-model="exportForm.scope">
              <label class="form-check-label" for="exportScopeTable">{{ $t('dbTools.exportScopeTable') }}</label>
            </div>
          </div>
        </div>
        <div v-if="exportForm.scope === 'table'" class="mb-3">
          <label class="form-label" for="exportTableName">{{ $t('dbTools.selectTableLabel') }}</label>
          <select id="exportTableName" class="form-select" v-model="exportForm.tableName">
            <option value="">{{ $t('dbTools.selectTablePlaceholder') }}</option>
            <option v-for="table in tables" :key="table.name" :value="table.name">{{ table.name }}</option>
          </select>
        </div>
        <div class="mb-3">
          <label class="form-label" for="exportFilename">{{ $t('dbTools.exportFilename') }}</label>
          <input id="exportFilename" type="text" class="form-control" v-model="exportForm.filename" placeholder="schema.sql">
        </div>
      </div>

      <!-- SQL 文件导入专属界面 -->
      <div v-else-if="selectedTool === 'importStructure'" class="tool-panel">
        <p class="small text-muted mb-2">
          {{ $t('dbTools.importSqlFileHint') }}
          {{ $t('dbTools.importSqlFileLimit') }}
        </p>
        <div class="mb-3">
          <input type="file" class="form-control" @change="handleImportFileSelect" accept=".sql,text/sql,text/plain">
        </div>
        <div v-if="importFile" class="alert alert-info small py-2">{{ $t('dbTools.selectedFile') }} {{ importFile.name }}</div>
      </div>

      <!-- 数据同步组件 -->
      <div v-else-if="selectedTool === 'sync'" class="tool-component sync-component">
        <!-- 源数据库配置 -->
        <div class="mb-4">
          <h6 class="text-primary mb-2"><i class="bi bi-database"></i> {{ $t('dbTools.sourceDatabase') }}</h6>
          <div class="row g-3">
            <div class="col-md-6">
              <label class="form-label">{{ $t('dbTools.databaseNameLabel') }}</label>
              <input type="text" class="form-control" v-model="syncConfig.source.database" readonly>
            </div>
            <div class="col-md-6">
              <label class="form-label">{{ $t('dbTools.selectTableLabel') }}</label>
              <select class="form-select" v-model="syncConfig.source.tableName">
                <option value="">{{ $t('dbTools.selectTablePlaceholder') }}</option>
                <option v-for="table in tables" :key="table.name" :value="table.name">{{ table.name }}</option>
              </select>
            </div>
          </div>
        </div>

        <!-- 目标数据库配置 -->
        <div class="mb-4">
          <h6 class="text-primary mb-2"><i class="bi bi-database"></i> {{ $t('dbTools.targetDatabase') }}</h6>
          
          <!-- 连接模式选择 -->
          <div class="mb-3">
            <div class="form-check form-switch">
              <input class="form-check-input" type="checkbox" v-model="useExistingConnection" id="useExistingConnection">
              <label class="form-check-label" for="useExistingConnection">{{ $t('dbTools.useExistingConnection') }}</label>
            </div>
          </div>
          
          <!-- 已配置连接选择 -->
          <div v-if="useExistingConnection" class="row g-3">
            <div class="col-md-6">
              <label class="form-label">{{ $t('dbTools.selectConnectionLabel') }}</label>
              <select class="form-select" v-model="selectedConnectionId">
                <option value="">{{ $t('dbTools.selectConnectionPlaceholder') }}</option>
                <option v-for="conn in connections" :key="conn.id" :value="conn.id">{{ conn.name }} ({{ conn.type }})</option>
              </select>
            </div>
            <div class="col-md-6">
              <label class="form-label">{{ $t('dbTools.selectDatabaseLabel') }}</label>
              <select class="form-select" v-model="selectedDatabaseName">
                <option value="">{{ $t('dbTools.selectDatabasePlaceholder') }}</option>
                <option v-for="db in databases" :key="db" :value="db">{{ db }}</option>
              </select>
            </div>
            <div class="col-md-12">
              <label class="form-label">{{ $t('dbTools.targetTableName') }}</label>
              <input type="text" class="form-control" v-model="syncConfig.target.tableName">
            </div>
          </div>
          
          <!-- 手动配置 -->
          <div v-else class="row g-3">
            <div class="col-md-4">
              <label class="form-label">{{ $t('dbTools.dbTypeLabel') }}</label>
              <select class="form-select" v-model="syncConfig.target.dbType">
                <option value="mysql">MySQL</option>
                <option value="postgresql">PostgreSQL</option>
                <option value="sqlite">SQLite</option>
                <option value="sqlserver">SQL Server</option>
                <option value="oracle">Oracle</option>
              </select>
            </div>
            <div class="col-md-4">
              <label class="form-label">{{ $t('dbTools.hostLabel') }}</label>
              <input type="text" class="form-control" v-model="syncConfig.target.host">
            </div>
            <div class="col-md-4">
              <label class="form-label">{{ $t('dbTools.portLabel') }}</label>
              <input type="number" class="form-control" v-model="syncConfig.target.port">
            </div>
            <div class="col-md-4">
              <label class="form-label">{{ $t('dbTools.dbNameLabel') }}</label>
              <input type="text" class="form-control" v-model="syncConfig.target.database">
            </div>
            <div class="col-md-4">
              <label class="form-label">{{ $t('dbTools.usernameLabel') }}</label>
              <input type="text" class="form-control" v-model="syncConfig.target.username">
            </div>
            <div class="col-md-4">
              <label class="form-label">{{ $t('dbTools.passwordLabel') }}</label>
              <input type="password" class="form-control" v-model="syncConfig.target.password">
            </div>
            <div class="col-md-6">
              <label class="form-label">{{ $t('dbTools.targetTableName') }}</label>
              <input type="text" class="form-control" v-model="syncConfig.target.tableName">
            </div>
          </div>
        </div>

        <!-- 同步选项 -->
        <div class="mb-4">
          <h6 class="text-primary mb-2"><i class="bi bi-sliders"></i> {{ $t('dbTools.syncOptions') }}</h6>
          <div class="row g-3">
            <div class="col-md-6">
              <div class="form-check">
                <input type="checkbox" class="form-check-input" v-model="syncConfig.options.syncStructure" id="syncStructure">
                <label class="form-check-label" for="syncStructure">{{ $t('dbTools.syncStructure') }}</label>
              </div>
            </div>
            <div class="col-md-6">
              <div class="form-check">
                <input type="checkbox" class="form-check-input" v-model="syncConfig.options.syncData" id="syncData">
                <label class="form-check-label" for="syncData">{{ $t('dbTools.syncData') }}</label>
              </div>
            </div>
            <div class="col-md-6">
              <div class="form-check">
                <input type="checkbox" class="form-check-input" v-model="syncConfig.options.dropIfExists" id="dropIfExists">
                <label class="form-check-label" for="dropIfExists">{{ $t('dbTools.dropIfExists') }}</label>
              </div>
            </div>
            <div class="col-md-6">
              <div class="form-check">
                <input type="checkbox" class="form-check-input" v-model="syncConfig.options.bulkInsert" id="bulkInsert">
                <label class="form-check-label" for="bulkInsert">{{ $t('dbTools.bulkInsert') }}</label>
              </div>
            </div>
            <div class="col-md-6">
              <div class="form-check">
                <input type="checkbox" class="form-check-input" v-model="syncConfig.options.overrideExisting" id="overrideExisting">
                <label class="form-check-label" for="overrideExisting">{{ $t('dbTools.overrideExisting') }}</label>
              </div>
            </div>
          </div>
        </div>
        
      </div>

      <!-- 只读查询工具：展示将要执行的 SQL，点击底部按钮才执行 -->
      <div v-else-if="queryPreview !== null" class="tool-panel">
        <p class="small text-muted mb-2">{{ $t('dbTools.runQueryHint') }}</p>
        <pre class="tool-sql-preview"><code>{{ queryPreview }}</code></pre>
        <p v-if="selectedTool === 'processList'" class="small text-muted mt-2 mb-0">
          <i class="bi bi-info-circle me-1"></i>{{ $t('dbTools.processListHint') }}
        </p>
      </div>

      <!-- 方言不支持时的明确提示 -->
      <div v-else-if="unsupportedToolMessage" class="tool-panel">
        <div class="alert alert-warning small mb-0">
          <i class="bi bi-exclamation-triangle me-1"></i>{{ unsupportedToolMessage }}
        </div>
      </div>

      <!-- 健康检查 -->
      <div v-else-if="selectedTool === 'healthCheck'" class="tool-panel">
        <p class="small text-muted mb-0">{{ $t('dbTools.healthCheckHint') }}</p>
      </div>

      <!-- 维护类工具 -->
      <div v-else class="tool-panel">
        <div v-if="selectedTool === 'clearLogs'" class="alert alert-warning small mb-3">
          <i class="bi bi-exclamation-triangle me-1"></i>{{ $t('dbTools.clearLogsWarning') }}
        </div>
        <p v-else class="small text-muted mb-3">{{ $t('dbTools.maintenanceHint') }}</p>
        <pre v-if="selectedTool === 'clearLogs'" class="tool-sql-preview"><code>{{ CLEAR_LOGS_SQL.join(';\n') + ';' }}</code></pre>
      </div>

      <!-- 当前工具实时进度与结构化结果 -->
      <div v-if="activeTaskForSelected || syncing" class="panel-progress">
        <span class="spinner-border spinner-border-sm me-2"></span>
        <span class="small">{{ activeTaskForSelected?.label || getToolTitle(selectedTool) }} · {{ activeTaskForSelected?.detail || $t('dbTools.executing') }}（{{ activeTaskForSelected?.elapsed ?? 0 }}s）</span>
        <div v-if="typeof activeTaskForSelected?.progress === 'number'" class="progress running-progress mt-1">
          <div class="progress-bar" :style="{ width: activeTaskForSelected.progress + '%' }"></div>
        </div>
      </div>
      <DbToolResult
        v-if="currentToolResult"
        :status="currentToolResult.status"
        :data="currentToolResult.data"
        :file-path="currentToolResult.filePath"
        :timestamp="currentToolResult.timestamp"
        :is-vscode="isVscodeWebview()"
        :row-actions="selectedTool === 'processList' && isMySqlConnection()"
        @open-file="openResultFile"
        @reveal-file="revealResultFile"
      >
        <template v-if="selectedTool === 'processList' && isMySqlConnection()" #row-actions="{ row }">
          <button
            type="button"
            class="btn btn-sm btn-outline-danger py-0"
            :disabled="isBusy || processIdOf(row) === null || processIdOf(row) === currentProcessId"
            :title="processIdOf(row) === currentProcessId ? $t('dbTools.killCurrentProcess') : $t('dbTools.killProcess')"
            @click="killProcess(row)"
          >
            <i class="bi bi-x-octagon me-1"></i>{{ $t('dbTools.killProcess') }}
          </button>
        </template>
      </DbToolResult>
        </div>

        <div class="tool-dialog-footer">
          <button type="button" class="btn btn-outline-secondary btn-sm" :disabled="isBusy" @click="closeTool">
            {{ $t('dbTools.closeBtn') }}
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="runDialogAction" :disabled="dialogActionDisabled">
            <span v-if="isBusy" class="spinner-border spinner-border-sm me-2"></span>
            <i v-else class="bi bi-play-fill"></i>
            {{ $t(dialogActionLabel) }}
          </button>
        </div>
      </div>
    </div>

  </div>
</template>

<script lang="ts" setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { DatabaseService, ConnectionService } from '@/service/database';
import { isDocumentDb } from '@/typings/database-types';
import { modal } from '@/utils/modal';
import { toast } from '@/utils/toast';
import { saveTextFile } from '@/utils/download';
import { isVSCodeEnvironment } from '@/platform/vscode/bridge';
import { isVscodeWebview, vscodeNotifyExported, vscodeOpenPath } from '@/platform/vscode/rpc';
import DbToolResult from './db-tool-result.vue';

const { t, te, locale } = useI18n();

const connectionService = new ConnectionService();

const props = defineProps<{
  connection: any;
  database: string;
}>();

const emit = defineEmits<{
  'execute-sql': [sql: string];
}>();

// 工具执行状态：拦截 databaseService 调用，立即展示「执行中」、耗时与后端实时进度
interface ActiveTask {
  key: string;
  label: string;
  detail: string;
  startedAt: number;
  progress?: number;
}
const TOOL_METHOD_LABELS: Record<string, string> = {
  backupDatabase: 'dbTools.backupDatabase',
  restoreDatabase: 'dbTools.restoreDatabase',
  optimizeDatabase: 'dbTools.optimizeDatabase',
  analyzeTables: 'dbTools.analyzeTables',
  repairTables: 'dbTools.repairTables',
  clearLogs: 'dbTools.clearLogs',
  checkHealth: 'dbTools.healthCheck',
  getStatistics: 'dbTools.dataStatistics',
  executeSql: 'dbTools.runQuery',
  executeQuery: 'dbTools.runQuery',
  syncTable: 'dbTools.dataSync',
  exportSchema: 'dbTools.exportStructure',
  exportTableSchema: 'dbTools.exportStructure',
  importSchema: 'dbTools.importStructure'
};
const activeTasks = ref<Record<string, ActiveTask>>({});
const clockTick = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | null = null;

function syncClockTimer() {
  if (Object.keys(activeTasks.value).length && !clockTimer) {
    clockTimer = setInterval(() => { clockTick.value = Date.now(); }, 500);
  } else if (!Object.keys(activeTasks.value).length && clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
}

function startToolTask(key: string) {
  const labelKey = TOOL_METHOD_LABELS[key];
  activeTasks.value[key] = {
    key,
    label: labelKey ? t(labelKey) : key,
    detail: t('dbTools.executing'),
    startedAt: Date.now()
  };
  syncClockTimer();
}

function updateToolTaskProgress(key: string, event: any) {
  const task = activeTasks.value[key];
  if (!task) return;
  const text = typeof event === 'string' ? event : event?.text;
  if (text) task.detail = text;
  if (typeof event?.progress === 'number') task.progress = event.progress;
}

function finishToolTask(key: string) {
  delete activeTasks.value[key];
  syncClockTimer();
}

const activeTaskList = computed(() =>
  Object.values(activeTasks.value).map((task) => ({
    ...task,
    elapsed: Math.max(0, Math.floor((clockTick.value - task.startedAt) / 1000))
  }))
);
const isBusy = computed(() => activeTaskList.value.length > 0);
const BUSY_METHOD_ALIASES: Record<string, string[]> = {
  runHealthCheck: ['checkHealth'],
  syncData: ['syncTable'],
  exportSchema: ['exportTableSchema'],
  executeQuery: ['executeSql']
};
function isToolBusy(methodKey: string): boolean {
  return Object.keys(activeTasks.value).some((key) =>
    key === methodKey || (BUSY_METHOD_ALIASES[methodKey] || []).includes(key)
  );
}

function createTrackedService<T extends object>(service: T): T {
  return new Proxy(service, {
    get(target, prop) {
      const fn = (target as any)[prop];
      // 只追踪耗时工具操作，避免表单数据加载（getTables/listBackups 等）闪出执行横幅
      if (typeof fn !== 'function' || typeof prop !== 'string' || !TOOL_METHOD_LABELS[prop]) return fn;
      return (...args: any[]) => {
        startToolTask(prop);
        const optionsIndex = prop === 'backupDatabase' ? 2 : prop === 'restoreDatabase' ? 3 : -1;
        if (optionsIndex >= 0) {
          const callerOptions = args[optionsIndex] && typeof args[optionsIndex] === 'object' ? args[optionsIndex] : {};
          args[optionsIndex] = {
            ...callerOptions,
            onProgress: (event: any) => {
              updateToolTaskProgress(prop, event);
              if (typeof callerOptions.onProgress === 'function') callerOptions.onProgress(event);
            }
          };
        }
        try {
          return Promise.resolve(fn.apply(target, args)).finally(() => finishToolTask(prop));
        } catch (error) {
          finishToolTask(prop);
          throw error;
        }
      };
    }
  }) as T;
}

const databaseService = createTrackedService(new DatabaseService());

// 状态管理
const selectedFile = ref<File | null>(null);
const restoring = ref(false);
const restoreSource = ref<'server' | 'local'>('server');
// VSCode webview 内的 <input type=file> 无法把文件交给宿主，隐藏本地恢复选项
const canUseLocalFile = !isVSCodeEnvironment();
// 远程代理连接（复合 id）的备份文件会落在远端机器，本机无法列出/恢复，服务端也会拒绝
const isRemoteProxyConnection = computed(() => !!(props.connection as any)?._remote || String(props.connection?.id || '').includes('::'));
const backupFiles = ref<Array<{ name: string; path: string; size: number; createdAt: number }>>([]);
const selectedBackupPath = ref('');
const restoreTables = ref<string[]>([]);
// 工具组件状态：每个工具拥有独立工作区与独立结果
interface ToolDef { key: string; icon: string; titleKey: string; methodKey: string }
interface ToolSectionDef { key: string; icon: string; titleKey: string; tools: ToolDef[] }
const toolSections: ToolSectionDef[] = [
  {
    key: 'backup', icon: 'bi bi-shield-check', titleKey: 'dbTools.dataBackup', tools: [
      { key: 'backup', icon: 'bi bi-download', titleKey: 'dbTools.backupDatabase', methodKey: 'backupDatabase' },
      { key: 'restore', icon: 'bi bi-upload', titleKey: 'dbTools.restoreDatabase', methodKey: 'restoreDatabase' },
      { key: 'schedule', icon: 'bi bi-clock', titleKey: 'dbTools.scheduledBackup', methodKey: 'saveSchedule' }
    ]
  },
  {
    key: 'users', icon: 'bi bi-people', titleKey: 'dbTools.userManagement', tools: [
      { key: 'userList', icon: 'bi bi-person-lines-fill', titleKey: 'dbTools.userList', methodKey: 'executeQuery' },
      { key: 'createUser', icon: 'bi bi-person-plus', titleKey: 'dbTools.createUser', methodKey: 'executeQuery' },
      { key: 'privileges', icon: 'bi bi-key', titleKey: 'dbTools.permissionMgmt', methodKey: 'executeQuery' }
    ]
  },
  {
    key: 'monitor', icon: 'bi bi-speedometer2', titleKey: 'dbTools.perfMonitor', tools: [
      { key: 'processList', icon: 'bi bi-activity', titleKey: 'dbTools.processList', methodKey: 'executeQuery' },
      { key: 'slowQueries', icon: 'bi bi-hourglass-split', titleKey: 'dbTools.slowQueries', methodKey: 'executeQuery' },
      { key: 'connections', icon: 'bi bi-diagram-3', titleKey: 'dbTools.connectionCount', methodKey: 'executeQuery' }
    ]
  },
  {
    key: 'optimization', icon: 'bi bi-gear-wide-connected', titleKey: 'dbTools.dbOptimization', tools: [
      { key: 'optimize', icon: 'bi bi-lightning-charge', titleKey: 'dbTools.optimizeDatabase', methodKey: 'optimizeDatabase' },
      { key: 'analyze', icon: 'bi bi-search', titleKey: 'dbTools.analyzeTables', methodKey: 'analyzeTables' },
      { key: 'repair', icon: 'bi bi-tools', titleKey: 'dbTools.repairTables', methodKey: 'repairTables' },
      { key: 'clearLogs', icon: 'bi bi-trash', titleKey: 'dbTools.clearLogs', methodKey: 'executeSql' }
    ]
  },
  {
    key: 'migration', icon: 'bi bi-arrow-left-right', titleKey: 'dbTools.dataMigration', tools: [
      { key: 'exportStructure', icon: 'bi bi-box-arrow-up-right', titleKey: 'dbTools.exportStructure', methodKey: 'exportSchema' },
      { key: 'importStructure', icon: 'bi bi-box-arrow-in-down', titleKey: 'dbTools.importStructure', methodKey: 'executeQuery' },
      { key: 'sync', icon: 'bi bi-arrow-repeat', titleKey: 'dbTools.dataSync', methodKey: 'syncData' }
    ]
  },
  {
    key: 'health', icon: 'bi bi-heart-pulse', titleKey: 'dbTools.healthCheck', tools: [
      { key: 'healthCheck', icon: 'bi bi-clipboard-check', titleKey: 'dbTools.healthCheck', methodKey: 'runHealthCheck' },
      { key: 'statistics', icon: 'bi bi-bar-chart', titleKey: 'dbTools.dataStatistics', methodKey: 'executeQuery' },
      { key: 'auditLog', icon: 'bi bi-journal-text', titleKey: 'dbTools.auditLog', methodKey: 'executeQuery' }
    ]
  }
];
const allTools = toolSections.flatMap((section) => section.tools);
const backupOnlyTools = ['backup', 'restore', 'schedule'];
const selectedTool = ref<string | null>(null);

// 同步功能状态
const syncing = ref(false);
const tables = ref<any[]>([]);
const connections = ref<any[]>([]);
const databases = ref<any[]>([]);
const useExistingConnection = ref(false);
const selectedConnectionId = ref('');
const selectedDatabaseName = ref('');

// 同步配置
const syncConfig = ref({
  source: {
    database: '',
    tableName: ''
  },
  target: {
    dbType: 'mysql',
    host: 'localhost',
    port: 3306,
    database: '',
    username: 'root',
    password: '',
    tableName: ''
  },
  options: {
    syncStructure: true,
    syncData: true,
    dropIfExists: false,
    bulkInsert: true,
    overrideExisting: false
  }
});

// 监听源表名变化，自动更新目标表名
watch(() => syncConfig.value.source.tableName, (newTableName) => {
  if (newTableName) {
    syncConfig.value.target.tableName = newTableName;
  }
});

// 组件挂载时初始化同步数据，并读取服务端备份计划
onMounted(() => {
  initSyncData();
  void loadServerSchedules();
  window.addEventListener('keydown', handleKeydown);
});
onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
});

// 监听连接ID变化，加载数据库列表
async function loadDatabases(connectionId: string) {
  if (!connectionId) {
    databases.value = [];
    selectedDatabaseName.value = '';
    return;
  }
  
  try {
    const res = await databaseService.getDatabases(connectionId);
    if (res.ret === 0) {
      databases.value = res.data || [];
    } else {
      databases.value = [];
    }
    selectedDatabaseName.value = '';
  } catch (error) {
    console.error('加载数据库列表失败:', error);
    databases.value = [];
    selectedDatabaseName.value = '';
  }
}

// 监听连接ID变化
watch(selectedConnectionId, (newVal) => {
  loadDatabases(newVal);
});

// 每个工具独立保存最近一次执行结果，不再统一堆到底部日志
interface ToolResultState {
  operation: string;
  status: 'success' | 'error' | 'info';
  timestamp: string;
  data: any;
  filePath?: string;
}
const toolResults = ref<Record<string, ToolResultState>>({});
const currentToolResult = computed(() => (selectedTool.value ? toolResults.value[selectedTool.value] : undefined));
// 同时只允许一个工具执行（执行期间禁用其他入口），直接取当前活跃任务即可
const activeTaskForSelected = computed(() => (selectedTool.value ? activeTaskList.value[0] : undefined));

const restoreOptions = ref({
  dropExisting: false
});

// SQL 文件导入（结构/脚本）状态
const importFile = ref<File | null>(null);
const importing = ref(false);

// 创建用户表单状态
const creatingUser = ref(false);
const createUserForm = ref({
  username: '',
  password: '',
  host: '%',
  role: ''
});

// 定时备份（服务端调度）状态
const scheduleForm = ref({ intervalMinutes: 60, enabled: false });
interface BackupSchedule {
  id: string;
  connectionId: string;
  databaseName: string;
  intervalMinutes: number;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
}
const backupSchedules = ref<BackupSchedule[]>([]);

// 验证同步表单
const isSyncFormValid = computed(() => {
  if (useExistingConnection.value) {
    return syncConfig.value.source.tableName &&
           selectedConnectionId.value &&
           selectedDatabaseName.value &&
           syncConfig.value.target.tableName &&
           (syncConfig.value.options.syncStructure || syncConfig.value.options.syncData);
  } else {
    return syncConfig.value.source.tableName &&
           syncConfig.value.target.host &&
           syncConfig.value.target.port &&
           syncConfig.value.target.database &&
           syncConfig.value.target.username &&
           syncConfig.value.target.tableName &&
           (syncConfig.value.options.syncStructure || syncConfig.value.options.syncData);
  }
});

// 写入当前工具专属结果（替代底部统一日志）
function addExecutionResult(operation: string, status: 'success' | 'error' | 'info', data: any, filePath?: string) {
  const timestamp = new Date().toLocaleString(locale.value, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  if (selectedTool.value) {
    toolResults.value[selectedTool.value] = { operation, status, timestamp, data, filePath };
  }
}

// 格式化错误信息
function formatError(error: any): any {
  const formatted: any = {
    success: false,
    message: error.msg || error.message || t('dbTools.unknownError')
  };
  if (error.stack) {
    formatted.stack = error.stack;
  }
  return formatted;
}

// 数据备份
function extractBackupFilePath(res: any): string {
  const raw = typeof res?.result === 'string'
    ? res.result
    : typeof res?.data?.result === 'string' ? res.data.result : '';
  const match = raw.match(/^(?:备份成功[^：]*：|Backup succeeded[^:]*:\s*)(.*)$/);
  return match ? match[1].trim() : '';
}

function openResultFile(filePath: string) {
  if (isVscodeWebview()) vscodeOpenPath(filePath, false, true);
}

function revealResultFile(filePath: string) {
  if (isVscodeWebview()) vscodeOpenPath(filePath, true);
}

async function backupDatabase() {
  const operation = t('dbTools.backupDatabase');
  try {
    const res = await databaseService.backupDatabase(props.connection?.id || '', props.database);
    if(res.ret === 0) {
      const filePath = extractBackupFilePath(res);
      addExecutionResult(operation, 'success', res, filePath);
      if (filePath && isVscodeWebview()) {
        vscodeNotifyExported(filePath, 'backup', true);
      }
    } else {
      modal.error(res.msg || t('dbTools.backupFailed'));
      addExecutionResult(operation, 'error', formatError(res));
    }
  } catch (error: any) {
    console.error('备份失败:', error);
    modal.error(error.msg || error.message || t('dbTools.backupFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  }
}

// 用户管理（只读）
/** 统一方言名，兼容 postgres / postgresql / mssql / sqlserver 等写法 */
function getDialect(): string {
  const raw = String(props.connection?.type || '').toLowerCase();
  if (['mysql', 'mariadb', 'aurora-mysql', 'auroramysql'].includes(raw)) return 'mysql';
  if (['postgres', 'postgresql', 'pg', 'aurora-postgresql', 'aurorapostgresql'].includes(raw)) return 'postgresql';
  if (['mssql', 'sqlserver', 'sql-server'].includes(raw)) return 'mssql';
  if (raw === 'oracle') return 'oracle';
  return raw;
}

function mysqlIdent(name: string): string {
  return '`' + String(name).replace(/`/g, '``') + '`';
}

function quoteIdent(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function sqlLiteral(value: string): string {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function userListSql(type: string): string | null {
  switch (type) {
    case 'mysql': return 'SELECT user, host FROM mysql.user';
    case 'postgresql': return 'SELECT rolname, rolsuper FROM pg_roles';
    case 'mssql': return 'SELECT name, type_desc FROM sys.database_principals';
    case 'oracle': return 'SELECT username, account_status FROM all_users';
    default: return null;
  }
}

function showUsersList() {
  const operation = t('dbTools.userList');
  const sql = userListSql(getDialect());
  if (!sql) {
    const message = t('dbTools.unsupportedDialect', { operation, type: props.connection?.type || t('common.unknown') });
    modal.warning(message);
    addExecutionResult(operation, 'error', { message });
    return;
  }
  runSqlTool(operation, sql);
}

/** 创建用户：按方言生成 DCL 语句；role/host 为可选参数 */
function createUserStatements(type: string, username: string, password: string, host: string, role: string): string[] | null {
  switch (type) {
    case 'mysql': {
      const user = `${mysqlIdent(username)}@${sqlLiteral(host || '%')}`;
      const statements = [`CREATE USER ${user} IDENTIFIED BY ${sqlLiteral(password)}`];
      if (role) statements.push(`GRANT ${mysqlIdent(role)} TO ${user}`);
      return statements;
    }
    case 'postgresql': {
      const user = quoteIdent(username);
      const statements = [`CREATE USER ${user} WITH PASSWORD ${sqlLiteral(password)}`];
      if (role) statements.push(`GRANT ${quoteIdent(role)} TO ${user}`);
      return statements;
    }
    case 'mssql': {
      const user = quoteIdent(username);
      const statements = [`CREATE LOGIN ${user} WITH PASSWORD = ${sqlLiteral(password)}`];
      if (role) statements.push(`ALTER SERVER ROLE ${quoteIdent(role)} ADD MEMBER ${user}`);
      return statements;
    }
    case 'oracle': {
      const user = quoteIdent(username);
      const statements = [`CREATE USER ${user} IDENTIFIED BY ${quoteIdent(password)}`];
      if (role) statements.push(`GRANT ${quoteIdent(role)} TO ${user}`);
      return statements;
    }
    default:
      return null;
  }
}

function prepareCreateUser() {
  createUserForm.value = { username: '', password: '', host: '%', role: '' };
}

async function performCreateUser() {
  const operation = t('dbTools.createUser');
  const { username, password, host, role } = createUserForm.value;
  if (!username.trim() || !password) {
    modal.warning(t('dbTools.fillUsernamePassword'));
    return;
  }
  const statements = createUserStatements(getDialect(), username.trim(), password, host.trim() || '%', role.trim());
  if (!statements) {
    const message = t('dbTools.unsupportedDialect', { operation, type: props.connection?.type || t('common.unknown') });
    modal.warning(message);
    addExecutionResult(operation, 'error', { message });
    return;
  }
  if (!props.connection?.id) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  // DCL 二次确认，避免误创建账号/授权
  const confirmed = await modal.confirm(
    t('dbTools.confirmCreateUser', { sql: statements.join(';\n') }),
    { title: t('dbTools.confirmCreateUserTitle') }
  );
  if (!confirmed) return;

  creatingUser.value = true;
  try {
    let success = 0;
    let failed = 0;
    for (const sql of statements) {
      try {
        const res = await databaseService.executeQuery(props.connection.id, sql, props.database);
        if (res?.ret === 0) {
          success++;
          addExecutionResult(operation, 'success', toDisplayData(sql, res.data));
        } else {
          failed++;
          addExecutionResult(operation, 'error', { sql, ...formatError(res) });
        }
      } catch (error: any) {
        failed++;
        addExecutionResult(operation, 'error', { sql, ...formatError(error) });
      }
    }
    addExecutionResult(operation, failed > 0 ? 'error' : 'success', {
      message: t('dbTools.createUserResult', { success, failed }),
      statements
    });
    if (failed === 0) {
      prepareCreateUser();
      toast.success(t('dbTools.userCreated'));
    }
  } finally {
    creatingUser.value = false;
  }
}

function privilegesSql(type: string): string | null {
  switch (type) {
    case 'mysql': return 'SHOW GRANTS FOR CURRENT_USER()';
    case 'postgresql': return 'SELECT * FROM information_schema.role_table_grants WHERE grantee = current_user LIMIT 100';
    case 'mssql': return "SELECT * FROM fn_my_permissions(NULL,'DATABASE')";
    case 'oracle': return 'SELECT * FROM session_privs';
    default: return null;
  }
}

function showPermissionsModal() {
  const operation = t('dbTools.permissionMgmt');
  const sql = privilegesSql(getDialect());
  if (!sql) {
    const message = t('dbTools.unsupportedDialect', { operation, type: props.connection?.type || t('common.unknown') });
    modal.warning(message);
    addExecutionResult(operation, 'error', { message });
    return;
  }
  // 只读查看当前连接权限，不提供 grant/revoke
  runSqlTool(operation, sql);
}

// 性能监控
/** 把查询结果规整成结果区可展示的结构（查询类为行数组，管理类为执行回执） */
function toDisplayData(sql: string, data: any): any {
  if (Array.isArray(data)) return { sql, rowCount: data.length, rows: data };
  if (data && typeof data === 'object') return { sql, ...data };
  return { sql, result: data };
}

/**
 * 工具页自己执行 SQL 并把结果写入结果区。
 * 旧实现只 emit('execute-sql') 交给上层编辑器执行，工具页仅留一句"已发送 SQL 查询"，
 * 查询结果在工具页永远看不到；改为本地执行后不再向上 emit，避免同一条 SQL 被执行两次
 * （对 FLUSH LOGS 这类非幂等语句尤其重要）。
 */
async function runSqlTool(operation: string, sql: string) {
  if (!props.connection?.id) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  try {
    const res = await databaseService.executeQuery(props.connection.id, sql, props.database);
    if (res.ret === 0) {
      addExecutionResult(operation, 'success', toDisplayData(sql, res.data));
    } else {
      modal.error(res.msg || t('dbTools.execFailed'));
      addExecutionResult(operation, 'error', { sql, ...formatError(res) });
    }
  } catch (error: any) {
    console.error(`${operation}失败:`, error);
    modal.error(error?.msg || error?.message || t('dbTools.execFailed'));
    addExecutionResult(operation, 'error', { sql, ...formatError(error) });
  }
}

/** 进程列表 / 慢日志 / SHOW STATUS 等是 MySQL 专有语句，其他方言给出明确提示。 */
function isMySqlConnection(): boolean {
  const type = String(props.connection?.type || '').toLowerCase();
  return ['mysql', 'mariadb', 'aurora-mysql', 'auroramysql'].includes(type);
}

function runMySqlTool(operation: string, sql: string) {
  if (!isMySqlConnection()) {
    const message = t('dbTools.mysqlOnly', { operation, type: props.connection?.type || t('common.unknown') });
    modal.warning(message);
    addExecutionResult(operation, 'error', { message });
    return;
  }
  runSqlTool(operation, sql);
}

const TOOL_SQL = {
  processList: 'SHOW PROCESSLIST',
  slowQueries: 'SELECT * FROM mysql.slow_log ORDER BY start_time DESC LIMIT 10',
  connections: 'SHOW STATUS LIKE "Threads_connected"',
  statistics: `
    SELECT
      table_name as '表名',
      table_rows as '记录数',
      ROUND(((data_length + index_length) / 1024 / 1024), 2) as '大小(MB)'
    FROM information_schema.tables
    WHERE table_schema = DATABASE()
    ORDER BY (data_length + index_length) DESC
  `,
  auditLog: 'SELECT * FROM mysql.general_log ORDER BY event_time DESC LIMIT 100'
};
const CLEAR_LOGS_SQL = [
  'TRUNCATE TABLE mysql.slow_log',
  'TRUNCATE TABLE mysql.general_log',
  'FLUSH LOGS'
];

function showProcessList() {
  void loadCurrentProcessId();
  runMySqlTool(t('dbTools.processList'), TOOL_SQL.processList);
}

/** 从 SHOW PROCESSLIST 行中提取正整数连接 ID（兼容 Id / ID 列名差异） */
function processIdOf(row: Record<string, any>): number | null {
  const entry = Object.entries(row || {}).find(([key]) => key.toLowerCase() === 'id');
  const value = Number(entry?.[1]);
  return Number.isInteger(value) && value > 0 ? value : null;
}

const currentProcessId = ref<number | null>(null);

/** 尽力识别当前工具连接自身的进程 ID，避免误杀导致后续刷新失败 */
async function loadCurrentProcessId() {
  const connectionId = props.connection?.id;
  if (!connectionId || !isMySqlConnection()) {
    currentProcessId.value = null;
    return;
  }
  try {
    const res: any = await new DatabaseService().executeQuery(connectionId, 'SELECT CONNECTION_ID() AS id', props.database);
    const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    currentProcessId.value = list.length ? processIdOf(list[0]) : null;
  } catch {
    currentProcessId.value = null;
  }
}

/** 终止指定 MySQL 连接：二次确认后执行 KILL，并刷新进程列表 */
async function killProcess(row: Record<string, any>) {
  const pid = processIdOf(row);
  if (pid === null) return;
  if (pid === currentProcessId.value) {
    modal.warning(t('dbTools.killCurrentProcess'));
    return;
  }
  const field = (name: string) => {
    const entry = Object.entries(row || {}).find(([key]) => key.toLowerCase() === name);
    return entry?.[1] == null ? '—' : String(entry[1]);
  };
  const confirmed = await modal.confirm(
    t('dbTools.confirmKillProcess', {
      id: pid,
      user: field('user'),
      host: field('host'),
      command: field('command'),
      time: field('time')
    }),
    { title: t('dbTools.confirmKillProcessTitle') }
  );
  if (!confirmed) return;

  const operation = `${t('dbTools.killProcess')} #${pid}`;
  try {
    await databaseService.executeQuery(props.connection.id, `KILL ${pid}`, props.database);
    const message = t('dbTools.killProcessSuccess', { id: pid });
    addExecutionResult(operation, 'success', { message, id: pid });
    toast.success(message);
    showProcessList();
  } catch (error: any) {
    modal.error(error?.msg || error?.message || t('dbTools.killProcessFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  }
}

function showSlowQueries() {
  runMySqlTool(t('dbTools.slowQueries'), TOOL_SQL.slowQueries);
}

function showConnectionsList() {
  runMySqlTool(t('dbTools.connectionCount'), TOOL_SQL.connections);
}

// 数据库优化
function maintenanceSupported(): boolean {
  return ['mysql', 'postgresql', 'cockroachdb', 'sqlite'].includes(getDialect());
}

function hasMaintenanceFailure(data: any): boolean {
  return data?.success === false || (
    Array.isArray(data?.results) && data.results.some((item: any) => item?.success === false)
  );
}

function finishMaintenance(operation: string, res: any): void {
  if (hasMaintenanceFailure(res.data)) {
    const firstError = res.data?.results?.find((item: any) => item?.success === false)?.error;
    modal.error(firstError || t('dbTools.execFailed'));
    addExecutionResult(operation, 'error', res.data);
    return;
  }
  addExecutionResult(operation, 'success', res.data);
}

function warnUnsupportedMaintenance(operation: string): void {
  const message = t('dbTools.maintenanceUnsupported', {
    operation,
    type: props.connection?.type || t('common.unknown')
  });
  modal.warning(message);
  addExecutionResult(operation, 'error', { message });
}

async function optimizeDatabase() {
  const operation = t('dbTools.optimizeDatabase');
  if (!maintenanceSupported()) {
    warnUnsupportedMaintenance(operation);
    return;
  }
  try {
    const res = await databaseService.optimizeDatabase(props.connection?.id || '', props.database);
    if(res.ret === 0) {
      finishMaintenance(operation, res);
    } else {
      modal.error(res.msg || t('dbTools.optimizeFailed'));
      addExecutionResult(operation, 'error', formatError(res));
    }
  } catch (error: any) {
    console.error('优化失败:', error);
    modal.error(error.msg || error.message || t('dbTools.optimizeFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  }
}

async function analyzeTables() {
  const operation = t('dbTools.analyzeTables');
  if (!maintenanceSupported()) {
    warnUnsupportedMaintenance(operation);
    return;
  }
  try {
    const res = await databaseService.analyzeTables(props.connection?.id || '', props.database);
    if(res.ret === 0) {
      finishMaintenance(operation, res);
    } else {
      modal.error(res.msg || t('dbTools.analyzeFailed'));
      addExecutionResult(operation, 'error', formatError(res));
    }
  } catch (error: any) {
    console.error('分析失败:', error);
    modal.error(error.msg || error.message || t('dbTools.analyzeFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  }
}

async function repairTables() {
  const operation = t('dbTools.repairTables');
  if (!maintenanceSupported()) {
    warnUnsupportedMaintenance(operation);
    return;
  }
  try {
    const res = await databaseService.repairTables(props.connection?.id || '', props.database);
    if(res.ret === 0) {
      finishMaintenance(operation, res);
    } else {
      modal.error(res.msg || t('dbTools.repairFailed'));
      addExecutionResult(operation, 'error', formatError(res));
    }
  } catch (error: any) {
    console.error('修复失败:', error);
    modal.error(error.msg || error.message || t('dbTools.repairFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  }
}

async function clearLogs() {
  const operation = t('dbTools.clearLogs');

  if (!isMySqlConnection()) {
    const message = t('dbTools.mysqlOnly', { operation, type: props.connection?.type || t('common.unknown') });
    modal.warning(message);
    addExecutionResult(operation, 'error', { message });
    return;
  }
  // 逐条执行：清理类语句非幂等，必须在工具页内执行并回显结果
  for (const sql of CLEAR_LOGS_SQL) {
    await runSqlTool(`${operation} - ${sql.split(' ')[1]}`, sql);
  }
}

// 数据迁移
const exportForm = ref({ scope: 'all' as 'all' | 'table', tableName: '', filename: '' });

function defaultSchemaFilename(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${props.database || 'schema'}-schema-${stamp}.sql`;
}

function prepareExportStructure() {
  exportForm.value = { scope: 'all', tableName: '', filename: defaultSchemaFilename() };
  const connectionId = props.connection?.id;
  if (!connectionId) return;
  void databaseService.getTables(connectionId, props.database).then((res) => {
    if (res.ret === 0) tables.value = res.data || [];
  }).catch((error) => {
    console.error('加载表列表失败:', error);
  });
}

/** 导出结构：在弹窗中确认范围与文件名后，调用后端并用现有 saveTextFile 落盘 */
async function performExportStructure() {
  const operation = t('dbTools.exportStructure');
  const connectionId = props.connection?.id;
  if (!connectionId) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  const scope = exportForm.value.scope;
  const tableName = exportForm.value.tableName;
  if (scope === 'table' && !tableName) {
    modal.warning(t('dbTools.exportSelectTable'));
    return;
  }
  const rawName = exportForm.value.filename.trim() || defaultSchemaFilename();
  const filename = /\.sql$/i.test(rawName) ? rawName : `${rawName}.sql`;
  try {
    const res: any = scope === 'table'
      ? await databaseService.exportTableSchema(connectionId, props.database, tableName)
      : await databaseService.exportSchema(connectionId, props.database);
    if ((res?.ret !== undefined && res.ret !== 0) || res?.success === false) {
      modal.error(res?.msg || t('dbTools.exportStructureFailed'));
      addExecutionResult(operation, 'error', formatError(res || { message: t('dbTools.exportStructureFailed') }));
      return;
    }
    // 兼容 { ret, msg, data: { success, schema } } 与 { ret, msg, schema } 两种返回形态
    const rawSchema = res?.schema ?? res?.data?.schema ?? (typeof res?.data === 'string' ? res.data : undefined);
    if (typeof rawSchema !== 'string' || !rawSchema.trim()) {
      const message = t('dbTools.noSchemaText');
      modal.warning(message);
      addExecutionResult(operation, 'error', { message, response: res });
      return;
    }
    const schema = rawSchema.trim();
    const saved = await saveTextFile(filename, schema, { SQL: ['sql'] });
    if (saved.cancelled) {
      addExecutionResult(operation, 'info', { message: t('dbTools.saveCancelled'), filename });
      return;
    }
    const savedPath = saved.path || filename;
    addExecutionResult(operation, 'success', {
      message: t('dbTools.exportStructureSuccess', { path: savedPath }),
      filename,
      path: savedPath,
      bytes: schema.length
    }, saved.path);
    if (saved.path && isVscodeWebview()) vscodeNotifyExported(saved.path, 'export', true);
    toast.success(t('dbTools.exportStructureSuccessToast'));
  } catch (error: any) {
    modal.error(error?.msg || error?.message || t('dbTools.exportStructureFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  }
}

/** 简单的 SQL 拆分：按分号切分并丢掉整行 -- 注释（不处理字符串/存储过程内的分号） */
function splitSqlStatements(text: string): string[] {
  return text
    .split(';')
    .map((part) => part
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .trim())
    .filter((part) => part.length > 0);
}

function handleImportFileSelect(event: Event) {
  const target = event.target as HTMLInputElement;
  importFile.value = target.files?.item(0) ?? null;
}

async function performImport() {
  if (!importFile.value) return;
  const connectionId = props.connection?.id;
  if (!connectionId) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  const operation = t('dbTools.importStructure');
  importing.value = true;
  try {
    const text = await importFile.value.text();
    const statements = splitSqlStatements(text);
    if (statements.length === 0) {
      addExecutionResult(operation, 'info', { message: t('dbTools.noSqlStatements') });
      return;
    }
    let success = 0;
    let failed = 0;
    for (const [i, sql] of statements.entries()) {
      const label = `${operation} [${i + 1}/${statements.length}]`;
      try {
        const res = await databaseService.executeQuery(connectionId, sql, props.database);
        if (res?.ret === 0) {
          success++;
          addExecutionResult(label, 'success', toDisplayData(sql, res.data));
        } else {
          failed++;
          addExecutionResult(label, 'error', { sql, ...formatError(res) });
        }
      } catch (error: any) {
        failed++;
        addExecutionResult(label, 'error', { sql, ...formatError(error) });
      }
    }
    addExecutionResult(operation, failed > 0 ? 'error' : 'success', {
      message: t('dbTools.ddlBatchHint'),
      total: statements.length,
      success,
      failed
    });
    importFile.value = null;
  } catch (error: any) {
    modal.error(error?.msg || error?.message || t('dbTools.readSqlFileFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  } finally {
    importing.value = false;
  }
}

// 健康检查
async function runHealthCheck() {
  const operation = t('dbTools.healthCheck');
  const connectionId = props.connection?.id || '';
  if (!connectionId) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }

  let res: any;
  try {
    res = await databaseService.checkHealth(connectionId, props.database);
  } catch (error: any) {
    modal.error(error.msg || error.message || t('dbTools.execFailed'));
    addExecutionResult(operation, 'error', formatError(error));
    return;
  }
  if (res.ret !== 0) {
    modal.error(res.msg || t('dbTools.execFailed'));
    addExecutionResult(operation, 'error', formatError(res));
    return;
  }

  const report = res.data || {};
  const labelFor = (checkKey: string): string => {
    switch (checkKey) {
      case 'connectivity': return t('dbTools.healthCheckConnection');
      case 'table_inventory': return t('dbTools.healthCheckTableInventory');
      case 'index_stats': return t('dbTools.healthCheckIndexStats');
      case 'index_validity': return t('dbTools.healthCheckIndexValidity');
      case 'table_integrity': return t('dbTools.healthCheckTableIntegrity');
      case 'unsupported': return t('dbTools.healthCheckUnsupported');
      default: return checkKey;
    }
  };
  const reasonText = (reason?: string, code?: string): string => {
    if (code) {
      const key = `monitor.reason.${code}`;
      if (te(key)) return t(key);
    }
    return reason || t('monitor.reason.UNKNOWN');
  };
  const messageFor = (check: any): string => {
    if (['error', 'unsupported', 'skipped'].includes(check.status)
      && (check.detail?.reason || check.detail?.reasonCode)) {
      return reasonText(check.detail.reason, check.detail.reasonCode);
    }
    switch (check.checkKey) {
      case 'connectivity': return t('dbTools.healthNormal');
      case 'table_inventory': return t('dbTools.tableCollectionCount', { n: check.detail?.tableCount ?? 0 });
      case 'index_stats': {
        const base = t('dbTools.indexCount', { n: check.detail?.indexCount ?? 0 });
        return check.detail?.partial
          ? `${base}；${t('dbTools.healthCheckPartial', { n: check.detail?.tableCount ?? 0, total: check.detail?.totalTableCount ?? 0 })}`
          : base;
      }
      case 'index_validity': return t('dbTools.healthCheckInvalidIndexes', { n: check.detail?.invalidIndexes ?? 0 });
      case 'table_integrity': return t('dbTools.healthCheckIntegrityOk');
      default: return '';
    }
  };

  const checkList = Array.isArray(report.checks) ? report.checks : [];
  if (checkList.length === 0) {
    modal.error(t('dbTools.execFailed'));
    addExecutionResult(operation, 'error', { reason: '健康检查报告为空' });
    return;
  }

  const results = checkList.map((check: any) => ({
    name: labelFor(check.checkKey),
    status: check.status === 'healthy' ? 'healthy'
      : check.status === 'unsupported' || check.status === 'skipped' ? 'unsupported' : 'error',
    message: messageFor(check),
    target: check.target
  }));
  const overall = results.some((item) => item.status === 'error')
    ? 'error'
    : results.some((item) => item.status === 'unsupported') ? 'info' : 'success';

  addExecutionResult(operation, overall, {
    dialect: report.dialect,
    mode: report.mode,
    integritySupported: report.integritySupported,
    truncated: report.truncated,
    durationMs: report.durationMs,
    summary: report.summary,
    checks: results
  });
}

function showStatistics() {
  runMySqlTool(t('dbTools.dataStatistics'), TOOL_SQL.statistics);
}

function showAuditLog() {
  runMySqlTool(t('dbTools.auditLog'), TOOL_SQL.auditLog);
}

// 恢复功能
function formatSize(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, index)).toFixed(1)} ${units[index]}`;
}

async function loadRestoreData() {
  restoreSource.value = 'server';
  selectedBackupPath.value = '';
  restoreTables.value = [];
  restoreOptions.value.dropExisting = false;
  selectedFile.value = null;
  const connectionId = props.connection?.id;
  if (!connectionId) return;
  try {
    const [backupRes, tablesRes] = await Promise.all([
      databaseService.listBackups(),
      databaseService.getTables(connectionId, props.database)
    ]);
    if (backupRes.ret === 0) backupFiles.value = backupRes.data?.files || [];
    if (tablesRes.ret === 0) tables.value = tablesRes.data || [];
  } catch (error) {
    console.error('加载备份列表失败:', error);
  }
}

function handleFileSelect(event: Event) {
  const target = event.target as HTMLInputElement;
  if (target.files && target.files.length > 0) {
    selectedFile.value = target.files[0] as File;
  }
}

/** 服务端恢复：从数据目录的备份文件执行，支持按表筛选与恢复前删表。 */
async function performServerRestore() {
  const connectionId = props.connection?.id;
  if (!connectionId || !selectedBackupPath.value) return;
  const operation = t('dbTools.restoreDatabase');
  restoring.value = true;
  try {
    await databaseService.restoreDatabase(connectionId, props.database, selectedBackupPath.value, {
      tables: restoreTables.value,
      dropExisting: restoreOptions.value.dropExisting,
      jobId: `restore-${Date.now()}`
    });
    const message = t('dbTools.restoreServerResult', {
      file: backupFiles.value.find(file => file.path === selectedBackupPath.value)?.name || selectedBackupPath.value,
      tables: restoreTables.value.length || t('dbTools.restoreAllTables')
    });
    toast.success(message);
    addExecutionResult(operation, 'success', { message, file: selectedBackupPath.value });
  } catch (error: any) {
    modal.error(error?.msg || error?.message || t('dbTools.restoreFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  } finally {
    restoring.value = false;
  }
}

/**
 * 客户端 SQL 文件恢复：读取文件文本后逐条执行（不再把 selectedFile.name 当作服务器路径）。
 * 限制见模态框说明：按分号朴素拆分，不解析存储过程/触发器中的分号与 DELIMITER，dropExisting 不生效。
 */
async function performRestore() {
  if (restoreSource.value === 'server') {
    await performServerRestore();
    return;
  }
  if (!selectedFile.value) return;
  const connectionId = props.connection?.id;
  if (!connectionId) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }

  const operation = t('dbTools.restoreDatabase');
  const file = selectedFile.value;
  restoring.value = true;
  try {
    const text = await file.text();
    const statements = splitSqlStatements(text);
    if (statements.length === 0) {
      addExecutionResult(operation, 'info', { message: t('dbTools.noSqlStatements') });
      return;
    }

    let success = 0;
    let failed = 0;
    for (const [i, sql] of statements.entries()) {
      const label = `${operation} [${i + 1}/${statements.length}]`;
      try {
        const res = await databaseService.executeQuery(connectionId, sql, props.database);
        if (res?.ret === 0) {
          success++;
          addExecutionResult(label, 'success', toDisplayData(sql, res.data));
        } else {
          failed++;
          addExecutionResult(label, 'error', { sql, ...formatError(res) });
        }
      } catch (error: any) {
        failed++;
        addExecutionResult(label, 'error', { sql, ...formatError(error) });
      }
    }

    addExecutionResult(operation, failed > 0 ? 'error' : 'success', {
      message: t('dbTools.restoreClientResult', { success, failed }),
      file: file.name,
      total: statements.length,
      success,
      failed
    });
  } catch (error: any) {
    console.error('恢复失败:', error);
    modal.error(error?.msg || error?.message || t('dbTools.restoreFailed'));
    addExecutionResult(operation, 'error', formatError(error));
  } finally {
    restoring.value = false;
  }
}

async function loadBackupFiles() {
  try {
    const res = await databaseService.listBackups();
    if (res.ret === 0) backupFiles.value = res.data?.files || [];
  } catch (error) {
    console.error('加载备份列表失败:', error);
  }
}

// 弹窗操作：打开工具只准备参数，所有执行都通过底部主按钮显式触发
const MYSQL_ONLY_TOOLS = ['processList', 'slowQueries', 'connections', 'statistics', 'auditLog', 'clearLogs'];
const MAINTENANCE_TOOLS = ['optimize', 'analyze', 'repair'];

const queryPreview = computed<string | null>(() => {
  const key = selectedTool.value;
  if (!key) return null;
  if (key === 'userList') return userListSql(getDialect());
  if (key === 'privileges') return privilegesSql(getDialect());
  const sqlKey = key as keyof typeof TOOL_SQL;
  if (Object.prototype.hasOwnProperty.call(TOOL_SQL, sqlKey)) return isMySqlConnection() ? TOOL_SQL[sqlKey] : null;
  return null;
});

const unsupportedToolMessage = computed(() => {
  const key = selectedTool.value;
  if (!key) return '';
  const type = props.connection?.type || t('common.unknown');
  if (['userList', 'privileges'].includes(key) && !queryPreview.value) {
    return t('dbTools.unsupportedDialect', { operation: getToolTitle(key), type });
  }
  if (MYSQL_ONLY_TOOLS.includes(key) && !isMySqlConnection()) {
    return t('dbTools.mysqlOnly', { operation: getToolTitle(key), type });
  }
  if (MAINTENANCE_TOOLS.includes(key) && !maintenanceSupported()) {
    return t('dbTools.maintenanceUnsupported', { operation: getToolTitle(key), type });
  }
  return '';
});

const DIALOG_ACTION_LABELS: Record<string, string> = {
  backup: 'dbTools.startBackup',
  restore: 'dbTools.restoreBtn',
  schedule: 'dbTools.saveCurrentSchedule',
  createUser: 'dbTools.createWithConfirm',
  exportStructure: 'dbTools.exportAndSave',
  importStructure: 'dbTools.importAndExecute',
  sync: 'dbTools.startSync',
  optimize: 'dbTools.startOptimize',
  analyze: 'dbTools.startAnalyze',
  repair: 'dbTools.startRepair',
  clearLogs: 'dbTools.confirmClearLogs',
  healthCheck: 'dbTools.startHealthCheck'
};
const dialogActionLabel = computed(() => {
  const key = selectedTool.value;
  return (key && DIALOG_ACTION_LABELS[key]) || 'dbTools.runQuery';
});

const dialogActionDisabled = computed(() => {
  const key = selectedTool.value;
  if (!key || isBusy.value || !props.connection?.id || !!unsupportedToolMessage.value) return true;
  switch (key) {
    case 'backup':
    case 'healthCheck':
      return false;
    case 'restore':
      return restoreSource.value === 'server' ? !selectedBackupPath.value : !selectedFile.value;
    case 'schedule':
      return !props.database;
    case 'createUser':
      return !createUserForm.value.username.trim() || !createUserForm.value.password;
    case 'exportStructure':
      return (exportForm.value.scope === 'table' && !exportForm.value.tableName) || !exportForm.value.filename.trim();
    case 'importStructure':
      return !importFile.value;
    case 'sync':
      return !isSyncFormValid.value;
    default:
      return false;
  }
});

const TOOL_ACTION_RUNNERS: Record<string, () => any> = {
  backup: backupDatabase,
  restore: performRestore,
  schedule: saveSchedule,
  createUser: performCreateUser,
  exportStructure: performExportStructure,
  importStructure: performImport,
  sync: performSync,
  optimize: optimizeDatabase,
  analyze: analyzeTables,
  repair: repairTables,
  clearLogs,
  healthCheck: runHealthCheck,
  userList: showUsersList,
  privileges: showPermissionsModal,
  processList: showProcessList,
  slowQueries: showSlowQueries,
  connections: showConnectionsList,
  statistics: showStatistics,
  auditLog: showAuditLog
};

function openTool(toolKey: string) {
  selectedTool.value = toolKey;
  // 只加载表单所需的列表/配置，不触发任何导出或执行
  if (toolKey === 'backup') void loadBackupFiles();
  else if (toolKey === 'restore') void loadRestoreData();
  else if (toolKey === 'schedule') void prepareSchedule();
  else if (toolKey === 'createUser') prepareCreateUser();
  else if (toolKey === 'exportStructure') prepareExportStructure();
  else if (toolKey === 'importStructure') importFile.value = null;
  else if (toolKey === 'sync') void initSyncData();
  else if (toolKey === 'processList') void loadCurrentProcessId();
}

function runDialogAction() {
  const key = selectedTool.value;
  if (!key || dialogActionDisabled.value) return;
  TOOL_ACTION_RUNNERS[key]?.();
}

function closeTool() {
  if (isBusy.value) return;
  selectedTool.value = null;
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && selectedTool.value && !isBusy.value) closeTool();
}

function getToolIcon(toolName: string): string {
  return allTools.find((item) => item.key === toolName)?.icon || 'bi-gear';
}

function getToolTitle(toolName: string): string {
  const key = allTools.find((item) => item.key === toolName)?.titleKey;
  return key ? t(key) : t('dbTools.toolTitle');
}


// 同步功能 - 初始化数据
async function initSyncData() {
  try {
    // 加载表列表
    const tablesRes = await databaseService.getTables(props.connection?.id || '', props.database);
    if (tablesRes.ret === 0) {
      tables.value = tablesRes.data || [];
    }
    
    // 加载已配置的数据库连接列表
    const connRes = await connectionService.getAllConnections();
    if (connRes.ret === 0) {
      connections.value = connRes.data || [];
    }
    
    // 设置源数据库信息
    syncConfig.value.source.database = props.database;
    
    // 默认选择当前连接
    if (props.connection?.id) {
      useExistingConnection.value = true;
      selectedConnectionId.value = props.connection.id;
    }
  } catch (error: any) {
    console.error('加载表列表失败:', error);
    modal.error(t('dbTools.loadTablesFailed'));
  }
}

// 重置同步状态
function resetSyncState() {
  syncing.value = false;
  tables.value = [];
  databases.value = [];
  useExistingConnection.value = false;
  selectedConnectionId.value = '';
  selectedDatabaseName.value = '';
  syncConfig.value = {
    source: {
      database: '',
      tableName: ''
    },
    target: {
      dbType: 'mysql',
      host: 'localhost',
      port: 3306,
      database: '',
      username: 'root',
      password: '',
      tableName: ''
    },
    options: {
      syncStructure: true,
      syncData: true,
      dropIfExists: false,
      bulkInsert: true,
      overrideExisting: false
    }
  };
}

async function performSync() {
  if (!isSyncFormValid.value) {
    modal.error(t('dbTools.syncConfigIncomplete'));
    return;
  }

  const operation = t('dbTools.dataSync');
  syncing.value = true;
  
  try {
    // 构建同步配置
    let syncData;
    if (useExistingConnection.value) {
      // 使用已配置连接
      syncData = {
        source: {
          database: syncConfig.value.source.database,
          tableName: syncConfig.value.source.tableName
        },
        target: {
          connectionId: selectedConnectionId.value,
          database: selectedDatabaseName.value,
          tableName: syncConfig.value.target.tableName
        },
        options: syncConfig.value.options
      };
    } else {
      // 使用手动配置
      syncData = syncConfig.value;
    }
    
    // 添加同步开始记录
    addExecutionResult(operation, 'info', {
      message: t('dbTools.syncStarted'),
      config: syncData
    });

    // 执行同步
    const res = await databaseService.syncTable(
      props.connection?.id || '',
      syncData
    );

    if (res.ret === 0) {
      const tables = res.data?.tables || [];
      let successCount = 0;
      let totalRows = 0;
      
      tables.forEach((table: any) => {
        if (table.rowsSynced > 0) {
          successCount++;
          totalRows += table.rowsSynced;
        }
      });
      
      addExecutionResult(operation, 'success', {
        message: t('dbTools.syncSuccess', { success: successCount, total: tables.length, rows: totalRows }),
        data: res.data
      });
      toast.success(t('dbTools.syncSuccessToast', { success: successCount, total: tables.length }));
    } else {
      addExecutionResult(operation, 'error', {
        message: res.msg || t('dbTools.syncFailed'),
        error: res.error
      });
      toast.error(res.msg || t('dbTools.syncFailed'));
    }
  } catch (error: any) {
    console.error('同步失败:', error);
    addExecutionResult(operation, 'error', formatError(error));
    toast.error(error.msg || error.message || t('dbTools.syncFailed'));
  } finally {
    syncing.value = false;
  }
}

// 定时备份：服务端调度，配置持久化在数据目录（仅服务端进程运行期间生效）
async function loadServerSchedules(): Promise<void> {
  try {
    const res = await databaseService.getBackupSchedules();
    backupSchedules.value = (res?.data?.schedules || []) as BackupSchedule[];
  } catch (error: any) {
    toast.error(t('dbTools.loadSchedulesFailed', { msg: error?.msg || error?.message || error }));
  }
}

async function prepareSchedule() {
  await loadServerSchedules();
  const saved = backupSchedules.value.find(
    (s) => s.connectionId === props.connection?.id && s.databaseName === props.database
  );
  scheduleForm.value = {
    intervalMinutes: Math.max(1, Math.floor(Number(saved?.intervalMinutes) || 60)),
    enabled: saved ? !!saved.enabled : true
  };
}

async function saveSchedule() {
  const connectionId = props.connection?.id || '';
  if (!connectionId || !props.database) {
    modal.warning(t('dbTools.selectConnectionFirst'));
    return;
  }
  const minutes = Math.max(1, Math.floor(Number(scheduleForm.value.intervalMinutes) || 60));
  scheduleForm.value.intervalMinutes = minutes;
  try {
    const existing = backupSchedules.value.find(
      (s) => s.connectionId === connectionId && s.databaseName === props.database
    );
    if (existing) {
      await databaseService.updateBackupSchedule(existing.id, {
        intervalMinutes: minutes,
        enabled: scheduleForm.value.enabled
      });
    } else {
      await databaseService.addBackupSchedule(connectionId, props.database, minutes, scheduleForm.value.enabled);
    }
    await loadServerSchedules();
    const status = scheduleForm.value.enabled ? t('dbTools.scheduleEnabled') : t('dbTools.scheduleDisabled');
    addExecutionResult(t('dbTools.scheduledBackup'), 'info', {
      message: t('dbTools.scheduleSaved', { n: minutes, status })
    });
  } catch (error: any) {
    modal.error(t('dbTools.saveScheduleFailed', { msg: error?.msg || error?.message || error }));
  }
}

async function toggleSchedule(s: BackupSchedule) {
  try {
    await databaseService.updateBackupSchedule(s.id, { enabled: !s.enabled });
    await loadServerSchedules();
  } catch (error: any) {
    modal.error(t('dbTools.updateScheduleFailed', { msg: error?.msg || error?.message || error }));
  }
}

async function removeSchedule(s: BackupSchedule) {
  const confirmed = await modal.confirm(t('dbTools.confirmDeleteSchedule', { name: `${s.connectionId}/${s.databaseName}` }));
  if (!confirmed) return;
  try {
    await databaseService.deleteBackupSchedule(s.id);
    await loadServerSchedules();
  } catch (error: any) {
    modal.error(t('dbTools.deleteScheduleFailed', { msg: error?.msg || error?.message || error }));
  }
}

async function runScheduleNow(s: BackupSchedule) {
  const operation = `${t('dbTools.scheduledBackup')} - ${s.databaseName}`;
  try {
    const res = await databaseService.runBackupSchedule(s.id);
    if (res?.ret === 0) {
      addExecutionResult(operation, 'success', res.data || res);
      await loadServerSchedules();
    } else {
      addExecutionResult(operation, 'error', formatError(res));
    }
  } catch (error: any) {
    addExecutionResult(operation, 'error', formatError(error));
  }
}
</script>

<style scoped>
.db-tools {
  background: var(--db-surface);
  border-radius: 8px;
}

.tools-header {
  padding: 6px 12px;
  border-bottom: 1px solid var(--db-border);
}

.tools-title {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--db-dark-color);
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.tools-content {
  padding: 12px;
  overflow-y: auto;
}

.tool-section {
  margin-bottom: 1rem;
}

.tool-section:last-child {
  margin-bottom: 0;
}

.section-title {
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--db-text-muted);
  margin-bottom: 0.5rem;
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.tool-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.tool-actions .btn {
  min-width: 108px;
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.tool-tiles {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.tool-tile {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 108px;
  padding: 0.4rem 0.65rem;
  border: 1px solid var(--db-border);
  border-radius: 5px;
  background: var(--db-surface);
  color: var(--db-dark-color);
  font-size: 0.8125rem;
  transition: border-color 0.15s, background 0.15s;
}

.tool-tile:hover:not(:disabled) {
  border-color: #3b82f6;
  background: var(--db-light-color);
}

.tool-tile.active {
  border-color: #3b82f6;
  box-shadow: 0 0 0 1px #3b82f6;
  font-weight: 600;
}

.tool-tile:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.tool-panel {
  padding: 12px;
}

.panel-progress {
  margin: 0 12px 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid #3b82f6;
  border-radius: 5px;
  background: rgba(59, 130, 246, 0.08);
  color: var(--db-dark-color);
}

.recent-backups .list-group-item {
  background: var(--db-surface);
  border-color: var(--db-border);
  color: var(--db-dark-color);
}

/* 每个工具独立的弹窗工作区 */
.tool-dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.5);
}

.tool-dialog {
  width: 100%;
  max-width: 640px;
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--db-border);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-dark-color);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.tool-dialog-wide {
  max-width: 820px;
}

.tool-dialog-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: none;
  padding: 0.6rem 1rem;
  background: var(--db-light-color);
  border-bottom: 1px solid var(--db-border);
}

.tool-dialog-title {
  margin: 0;
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--db-dark-color);
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.tool-dialog-db {
  max-width: 40%;
}

.tool-dialog-body {
  flex: 1 1 auto;
  overflow-y: auto;
}

.tool-dialog-body .tool-panel,
.tool-dialog-body .tool-component {
  padding: 1rem 0.875rem;
}

.tool-dialog-body .tool-component.sync-component {
  background: var(--db-surface);
}

.tool-dialog-body .panel-progress {
  margin: 0 0.875rem 0.5rem;
}

.tool-dialog-body .tool-result {
  margin: 0 0.875rem 0.875rem;
}

.tool-sql-preview {
  margin: 0;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--db-border);
  border-radius: 5px;
  background: var(--db-bg-soft);
  color: var(--db-dark-color);
  font-size: 0.8rem;
  line-height: 1.5;
  max-height: 220px;
  overflow: auto;
}

.tool-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  flex: none;
  padding: 0.6rem 1rem;
  background: var(--db-light-color);
  border-top: 1px solid var(--db-border);
}

.tool-running-banner {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-bottom: 1rem;
  padding: 0.75rem 1rem;
  border: 1px solid #3b82f6;
  border-left: 4px solid #3b82f6;
  border-radius: 6px;
  background: rgba(59, 130, 246, 0.08);
}

.running-task {
  display: flex;
  align-items: flex-start;
}

.running-task-body {
  flex: 1;
  min-width: 0;
}

.running-task-title {
  font-size: 0.9rem;
  color: var(--db-dark-color);
}

.running-task-detail {
  font-size: 0.8125rem;
  color: var(--db-darker-color);
  margin-top: 0.25rem;
  word-break: break-word;
}

.running-progress {
  height: 4px;
}

</style>