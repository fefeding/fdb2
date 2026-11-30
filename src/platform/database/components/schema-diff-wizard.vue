<template>
  <div class="schema-diff-wizard">
    <div class="wizard-header">
      <div>
        <h3><i class="bi bi-git"></i> {{ $t('schemaDiff.title') }}</h3>
        <p class="wizard-desc">{{ $t('schemaDiff.desc') }}</p>
      </div>
    </div>

    <div class="wizard-selectors">
      <div class="selector-panel">
        <h4>{{ $t('schemaDiff.source') }}</h4>
        <select v-model="sourceConnId" class="form-select" @change="loadSourceDatabases">
          <option value="">{{ $t('schemaDiff.selectConnection') }}</option>
          <option v-for="conn in connections" :key="conn.id" :value="conn.id">{{ conn.name }}</option>
        </select>
        <select v-model="sourceDb" class="form-select" :disabled="!sourceConnId">
          <option value="">{{ $t('schemaDiff.selectDatabase') }}</option>
          <option v-for="db in sourceDbs" :key="db" :value="db">{{ db }}</option>
        </select>
      </div>
      <div class="selector-arrow"><i class="bi bi-arrow-right"></i></div>
      <div class="selector-panel">
        <h4>{{ $t('schemaDiff.target') }}</h4>
        <select v-model="targetConnId" class="form-select" @change="loadTargetDatabases">
          <option value="">{{ $t('schemaDiff.selectConnection') }}</option>
          <option v-for="conn in connections" :key="conn.id" :value="conn.id">{{ conn.name }}</option>
        </select>
        <select v-model="targetDb" class="form-select" :disabled="!targetConnId">
          <option value="">{{ $t('schemaDiff.selectDatabase') }}</option>
          <option v-for="db in targetDbs" :key="db" :value="db">{{ db }}</option>
        </select>
      </div>
      <button class="btn btn-primary compare-btn" @click="runCompare" :disabled="!canCompare || loading">
        <i class="bi bi-search"></i>
        {{ loading ? $t('schemaDiff.comparing') : $t('schemaDiff.compare') }}
      </button>
    </div>

    <div v-if="error" class="wizard-error alert alert-danger">
      <i class="bi bi-exclamation-triangle"></i> {{ error }}
    </div>

    <template v-if="result">
      <div class="summary-row">
        <div class="summary-card"><span>{{ result.summary.matched }}</span><small>{{ $t('schemaDiff.summaryMatched') }}</small></div>
        <div class="summary-card changed"><span>{{ result.summary.changed }}</span><small>{{ $t('schemaDiff.summaryChanged') }}</small></div>
        <div class="summary-card"><span>{{ result.summary.sourceOnly }}</span><small>{{ $t('schemaDiff.summarySourceOnly') }}</small></div>
        <div class="summary-card"><span>{{ result.summary.targetOnly }}</span><small>{{ $t('schemaDiff.summaryTargetOnly') }}</small></div>
        <div class="summary-card" :class="{ danger: result.summary.errors > 0 }"><span>{{ result.summary.errors }}</span><small>{{ $t('schemaDiff.summaryErrors') }}</small></div>
      </div>

      <div v-if="result.crossDialect" class="alert alert-warning cross-dialect-note">
        <i class="bi bi-info-circle"></i> {{ $t('schemaDiff.crossDialectHint') }}
      </div>
      <div v-if="result.readErrors?.length" class="alert alert-warning">
        <div v-for="message in result.readErrors" :key="message">{{ message }}</div>
      </div>

      <div class="wizard-actions">
        <button class="btn btn-outline-secondary btn-sm" @click="selectExecutable">
          {{ $t('schemaDiff.selectExecutable') }}
        </button>
        <button class="btn btn-outline-secondary btn-sm" @click="selected = []">
          {{ $t('schemaDiff.clearSelection') }}
        </button>
        <span class="selected-count">{{ $t('schemaDiff.selectedCount', { n: selected.length }) }}</span>
        <button class="btn btn-warning btn-sm execute-btn" @click="runMigration" :disabled="!selected.length || executing">
          <i class="bi bi-play-fill"></i>
          {{ executing ? $t('schemaDiff.executing') : $t('schemaDiff.execute') }}
        </button>
      </div>

      <div class="table-list">
        <div v-for="item in result.tables" :key="item.tableName" class="table-diff-card">
          <div class="table-diff-head">
            <label class="diff-check" v-if="canExecute(item)">
              <input type="checkbox" v-model="selected" :value="item.tableName" />
            </label>
            <span class="diff-status" :class="item.status">{{ statusText(item.status) }}</span>
            <strong class="diff-name">{{ item.tableName }}</strong>
            <span class="diff-summary-text">{{ diffSummary(item) }}</span>
          </div>
          <div v-if="item.error" class="diff-error"><i class="bi bi-exclamation-circle"></i> {{ item.error }}</div>
          <details v-if="item.preview" class="diff-sql">
            <summary>{{ $t('schemaDiff.sqlPreview') }}</summary>
            <pre>{{ item.preview }}</pre>
          </details>
        </div>
        <div v-if="!result.tables.length" class="empty-state">{{ $t('schemaDiff.noTables') }}</div>
      </div>

      <div v-if="executionResult" class="execution-result">
        <h4>{{ $t('schemaDiff.executionResult') }} — {{ executionResult.message }}</h4>
        <div v-for="row in executionResult.results" :key="row.table" class="execution-row" :class="row.ok ? 'ok' : 'failed'">
          <i :class="row.ok ? 'bi bi-check-circle' : 'bi bi-x-circle'"></i>
          <span>{{ row.table }}</span>
          <small>{{ row.skipped ? $t('schemaDiff.skipped') : (row.error || $t('schemaDiff.applied')) }}</small>
        </div>
      </div>
    </template>
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ConnectionService, DatabaseService } from '@/service/database';
import type { ConnectionEntity } from '@/typings/database';
import { modal } from '@/utils/modal';

const { t, te } = useI18n();
const connectionService = new ConnectionService();
const databaseService = new DatabaseService();

const connections = ref<ConnectionEntity[]>([]);
const sourceConnId = ref('');
const sourceDb = ref('');
const targetConnId = ref('');
const targetDb = ref('');
const sourceDbs = ref<string[]>([]);
const targetDbs = ref<string[]>([]);
const result = ref<any>(null);
const selected = ref<string[]>([]);
const executionResult = ref<any>(null);
const loading = ref(false);
const executing = ref(false);
const error = ref('');

const canCompare = computed(() => !!(sourceConnId.value && sourceDb.value && targetConnId.value && targetDb.value));

function unwrap(response: any): any {
  return response?.data ?? response;
}

async function loadConnections() {
  try {
    connections.value = unwrap(await connectionService.getAllConnections()) || [];
  } catch (err: any) {
    error.value = err?.message || String(err);
  }
}

async function loadSourceDatabases() {
  sourceDbs.value = [];
  sourceDb.value = '';
  if (!sourceConnId.value) return;
  try {
    sourceDbs.value = unwrap(await databaseService.getDatabases(sourceConnId.value)) || [];
  } catch (err: any) {
    error.value = err?.message || String(err);
  }
}

async function loadTargetDatabases() {
  targetDbs.value = [];
  targetDb.value = '';
  if (!targetConnId.value) return;
  try {
    targetDbs.value = unwrap(await databaseService.getDatabases(targetConnId.value)) || [];
  } catch (err: any) {
    error.value = err?.message || String(err);
  }
}

async function runCompare() {
  if (!canCompare.value) return;
  loading.value = true;
  error.value = '';
  result.value = null;
  selected.value = [];
  executionResult.value = null;
  try {
    result.value = unwrap(await databaseService.previewCrossDbDiff(
      { connectionId: sourceConnId.value, database: sourceDb.value },
      { connectionId: targetConnId.value, database: targetDb.value }
    ));
  } catch (err: any) {
    error.value = err?.message || err?.msg || String(err);
  } finally {
    loading.value = false;
  }
}

function canExecute(item: any): boolean {
  return !item.error && Array.isArray(item.statements) && item.statements.length > 0;
}

function selectExecutable() {
  selected.value = (result.value?.tables || []).filter(canExecute).map((item: any) => item.tableName);
}

function statusText(status: string): string {
  const key = `schemaDiff.status.${status}`;
  return te(key) ? t(key) : status;
}

function diffSummary(item: any): string {
  const cs = item.changeSet;
  if (!cs) {
    return item.status === 'source_only' ? t('schemaDiff.createTable') : t('schemaDiff.targetOnlyHint');
  }
  const parts: string[] = [];
  if (cs.added?.length) parts.push(`${t('schemaDiff.added')}: ${cs.added.map((c: any) => c.name).join(', ')}`);
  if (cs.dropped?.length) parts.push(`${t('schemaDiff.dropped')}: ${cs.dropped.join(', ')}`);
  if (cs.modified?.length) parts.push(`${t('schemaDiff.modified')}: ${cs.modified.map((c: any) => c.name).join(', ')}`);
  if (cs.primaryKey) parts.push(t('schemaDiff.primaryKeyChanged'));
  if (cs.comment) parts.push(t('schemaDiff.commentChanged'));
  return parts.join(' · ') || t('schemaDiff.identical');
}

async function runMigration() {
  if (!selected.value.length) return;
  const confirmed = await modal.confirm(t('schemaDiff.confirmExecute', { n: selected.value.length }), {
    title: t('schemaDiff.execute')
  });
  if (!confirmed) return;
  executing.value = true;
  error.value = '';
  try {
    executionResult.value = unwrap(await databaseService.executeCrossDbMigration(
      { connectionId: sourceConnId.value, database: sourceDb.value },
      { connectionId: targetConnId.value, database: targetDb.value },
      selected.value
    ));
    await runCompare();
  } catch (err: any) {
    error.value = err?.message || err?.msg || String(err);
  } finally {
    executing.value = false;
  }
}

onMounted(loadConnections);
</script>

<style scoped>
.schema-diff-wizard {
  padding: 1rem;
  color: var(--db-dark-color);
}

.wizard-header h3 {
  margin: 0 0 0.25rem;
  font-size: 1.2rem;
}

.wizard-desc {
  color: var(--db-darker-color);
  font-size: 0.85rem;
  margin-bottom: 1rem;
}

.wizard-selectors {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
  gap: 0.75rem;
  align-items: end;
  background: var(--db-surface);
  border: 1px solid var(--db-border-gray);
  border-radius: 10px;
  padding: 1rem;
}

.selector-panel h4 {
  font-size: 0.85rem;
  margin: 0 0 0.5rem;
}

.selector-panel select {
  margin-bottom: 0.4rem;
  font-size: 0.85rem;
}

.selector-arrow {
  align-self: center;
  color: var(--db-darker-color);
}

.compare-btn {
  white-space: nowrap;
  font-size: 0.85rem;
}

.wizard-error {
  margin-top: 1rem;
}

.summary-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 1rem 0;
}

.summary-card {
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  background: var(--db-surface);
  padding: 0.75rem;
  text-align: center;
}

.summary-card span {
  display: block;
  font-size: 1.4rem;
  font-weight: 700;
}

.summary-card small {
  color: var(--db-darker-color);
  font-size: 0.75rem;
}

.summary-card.changed span { color: #ffc107; }
.summary-card.danger span { color: #dc3545; }

.cross-dialect-note {
  font-size: 0.85rem;
}

.wizard-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 0.75rem;
  flex-wrap: wrap;
}

.selected-count {
  font-size: 0.8rem;
  color: var(--db-darker-color);
}

.execute-btn {
  margin-left: auto;
}

.table-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  max-height: 55vh;
  overflow: auto;
}

.table-diff-card {
  border: 1px solid var(--db-border-gray);
  border-left-width: 3px;
  border-radius: 6px;
  background: var(--db-surface);
  padding: 0.5rem 0.75rem;
}

.table-diff-card:has(.diff-check input:checked) { border-left-color: #ffc107; }

.table-diff-head {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.diff-check {
  margin: 0;
}

.diff-status {
  font-size: 0.7rem;
  padding: 0.1rem 0.35rem;
  border-radius: 999px;
  background: var(--db-bg-soft);
  color: var(--db-darker-color);
}

.diff-status.source_only { background: rgba(25, 135, 84, 0.12); color: #198754; }
.diff-status.target_only { background: rgba(108, 117, 125, 0.12); }

.diff-name {
  font-family: monospace;
  font-size: 0.9rem;
}

.diff-summary-text {
  font-size: 0.78rem;
  color: var(--db-darker-color);
}

.diff-error {
  margin-top: 0.35rem;
  color: #dc3545;
  font-size: 0.78rem;
}

.diff-sql {
  margin-top: 0.4rem;
  font-size: 0.78rem;
}

.diff-sql pre {
  max-height: 180px;
  overflow: auto;
  background: var(--db-bg-soft);
  padding: 0.5rem;
  border-radius: 4px;
  font-size: 0.72rem;
}

.execution-result {
  margin-top: 1rem;
  border: 1px solid var(--db-border-gray);
  border-radius: 8px;
  padding: 0.75rem 1rem;
}

.execution-result h4 {
  font-size: 0.9rem;
  margin: 0 0 0.5rem;
}

.execution-row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-size: 0.82rem;
  padding: 0.2rem 0;
}

.execution-row.ok { color: #198754; }
.execution-row.failed { color: #dc3545; }
.execution-row small { color: var(--db-darker-color); }

@media (max-width: 1000px) {
  .wizard-selectors { grid-template-columns: 1fr; }
  .selector-arrow { display: none; }
  .summary-row { grid-template-columns: repeat(2, 1fr); }
}
</style>
