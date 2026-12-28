<template>
  <div class="tool-result" :class="`tool-result-${status}`">
    <div class="tool-result-head">
      <i :class="statusIcon"></i>
      <span class="tool-result-message">{{ summaryText }}</span>
      <span v-if="timestamp" class="text-muted small ms-auto">{{ timestamp }}</span>
      <button type="button" class="btn btn-sm btn-link py-0 ms-2" @click="showRaw = !showRaw">
        {{ showRaw ? t('dbTools.hideRawJson') : t('dbTools.rawJson') }}
      </button>
    </div>

    <div v-if="filePath && isVscode" class="tool-result-file">
      <button type="button" class="btn btn-outline-primary btn-sm me-2" @click="$emit('open-file', filePath)">
        <i class="bi bi-file-earmark-text"></i> {{ t('dbTools.openResultFile') }}
      </button>
      <button type="button" class="btn btn-outline-secondary btn-sm" @click="$emit('reveal-file', filePath)">
        <i class="bi bi-folder2-open"></i> {{ t('dbTools.revealResultFile') }}
      </button>
      <div class="tool-result-path text-break small mt-2"><code>{{ filePath }}</code></div>
    </div>

    <div v-if="cards.length" class="tool-result-cards">
      <div v-for="card in cards" :key="card.label" class="tool-result-card">
        <div class="card-label">{{ card.label }}</div>
        <div class="card-value" :class="card.tone">{{ card.value }}</div>
      </div>
    </div>

    <div v-if="columns.length" class="tool-result-table-wrap">
      <div class="d-flex justify-content-between align-items-center mb-1">
        <span class="small text-muted">{{ t('dbTools.totalRows', { n: rows.length }) }}</span>
        <span v-if="sql" class="small text-muted text-truncate ms-3" :title="sql"><code>{{ sql }}</code></span>
      </div>
      <div class="table-responsive tool-result-table-scroll">
        <table class="table table-sm table-hover mb-0">
          <thead>
            <tr>
              <th v-for="col in columns" :key="col" class="text-nowrap">{{ col }}</th>
              <th v-if="rowActions" class="text-nowrap">{{ t('common.operation') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in rows" :key="index">
              <td v-for="col in columns" :key="col" :title="cellText(row[col])" class="cell-clamp">
                {{ cellText(row[col]) }}
              </td>
              <td v-if="rowActions" class="text-nowrap">
                <slot name="row-actions" :row="row" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <pre v-if="showRaw || (!summaryText && !columns.length && !cards.length)" class="tool-result-raw"><code>{{ prettyJson }}</code></pre>
  </div>
</template>

<script lang="ts" setup>
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
  status: 'success' | 'error' | 'info';
  data: any;
  filePath?: string;
  timestamp?: string;
  isVscode?: boolean;
  /** 是否在表格末尾显示行操作列（由调用方通过 #row-actions 插槽填充） */
  rowActions?: boolean;
}>();

defineEmits<{
  'open-file': [path: string];
  'reveal-file': [path: string];
}>();

const { t } = useI18n();
const showRaw = ref(false);

const statusIcon = computed(() => {
  if (props.status === 'success') return 'bi bi-check-circle-fill text-success';
  if (props.status === 'error') return 'bi bi-x-circle-fill text-danger';
  return 'bi bi-info-circle-fill text-info';
});

const summaryText = computed(() => {
  const data = props.data;
  if (typeof data === 'string') return data;
  if (data && typeof data === 'object') {
    if (typeof data.message === 'string' && data.message) return data.message;
    if (typeof data.result === 'string' && data.result) return data.result;
  }
  if (props.status === 'success') return t('dbTools.resultSuccess');
  if (props.status === 'error') return t('dbTools.resultError');
  return t('dbTools.resultInfo');
});

const prettyJson = computed(() => {
  try {
    return JSON.stringify(props.data ?? null, null, 2);
  } catch {
    return String(props.data ?? '');
  }
});

function cellText(value: any): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

type Row = Record<string, any>;

/** 兼容 { columns, rows[][] } 与 rows[{}] 两种查询结果形态 */
const tableModel = computed<{ columns: string[]; rows: Row[]; sql?: string }>(() => {
  const data = props.data;
  if (!data || typeof data !== 'object') return { columns: [], rows: [] };

  if (Array.isArray(data.columns) && Array.isArray(data.rows) && data.columns.length) {
    const columns = data.columns.map(String);
    const rows = data.rows.map((row: any) => {
      const obj: Row = {};
      columns.forEach((col, idx) => { obj[col] = Array.isArray(row) ? row[idx] : row?.[col]; });
      return obj;
    });
    return { columns, rows, sql: typeof data.sql === 'string' ? data.sql : undefined };
  }

  const candidates = [data.rows, data.checks, data.results, data.data?.rows];
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length && typeof candidate[0] === 'object' && !Array.isArray(candidate[0])) {
      const columns = Array.from(new Set(candidate.flatMap((row: any) => Object.keys(row || {})))).slice(0, 20);
      return { columns, rows: candidate as Row[], sql: typeof data.sql === 'string' ? data.sql : undefined };
    }
  }
  if (Array.isArray(data) && data.length && typeof data[0] === 'object') {
    const columns = Array.from(new Set(data.flatMap((row: any) => Object.keys(row || {})))).slice(0, 20);
    return { columns, rows: data as Row[] };
  }
  return { columns: [], rows: [], sql: typeof data.sql === 'string' ? data.sql : undefined };
});

const columns = computed(() => tableModel.value.columns);
const rows = computed(() => tableModel.value.rows);
const sql = computed(() => tableModel.value.sql);

const cards = computed(() => {
  const data = props.data;
  if (!data || typeof data !== 'object') return [] as Array<{ label: string; value: string; tone: string }>;
  const result: Array<{ label: string; value: string; tone: string }> = [];
  const push = (label: string, value: any, tone = '') => {
    if (value === undefined || value === null || value === '') return;
    result.push({ label, value: typeof value === 'object' ? JSON.stringify(value) : String(value), tone });
  };

  if (data.summary && typeof data.summary === 'object') {
    for (const [key, value] of Object.entries(data.summary)) {
      push(key, value, value === false || value === 'fail' || value === 'error' ? 'text-danger' : '');
    }
  }
  push(t('dbTools.statTotal'), data.total);
  push(t('dbTools.statSuccess'), data.success, 'text-success');
  push(t('dbTools.statFailed'), data.failed, data.failed ? 'text-danger' : 'text-success');
  push(t('dbTools.statRowCount'), data.rowCount);
  push(t('dbTools.statDialect'), data.dialect);
  push(t('dbTools.statMode'), data.mode);
  push(t('dbTools.statBytes'), data.bytes);
  if (typeof data.durationMs === 'number') push(t('dbTools.statDuration'), `${data.durationMs} ms`);
  if (typeof data.integritySupported === 'boolean') {
    push(t('dbTools.statIntegrity'), data.integritySupported ? t('common.yes') : t('common.no'));
  }
  return result.slice(0, 12);
});
</script>

<style scoped>
.tool-result {
  margin-top: 0.75rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--db-border);
  border-left: 4px solid #3b82f6;
  border-radius: 6px;
  background: var(--db-surface);
}
.tool-result-success { border-left-color: #22c55e; }
.tool-result-error { border-left-color: #ef4444; }
.tool-result-info { border-left-color: #3b82f6; }

.tool-result-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.tool-result-head i { font-size: 1.05rem; }
.tool-result-message { font-weight: 600; color: var(--db-dark-color); }

.tool-result-file {
  margin-top: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px dashed var(--db-gray-medium);
}
.tool-result-path code { color: var(--db-darker-color); word-break: break-all; }

.tool-result-cards {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.75rem;
}
.tool-result-card {
  min-width: 110px;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--db-gray-medium);
  border-radius: 6px;
  background: var(--db-bg-soft4);
}
.card-label { font-size: 0.75rem; color: var(--db-darker-color); }
.card-value { font-weight: 600; font-size: 0.95rem; color: var(--db-dark-color); }

.tool-result-table-wrap { margin-top: 0.75rem; }
.tool-result-table-scroll { max-height: 340px; overflow: auto; border: 1px solid var(--db-gray-medium); border-radius: 4px; }
.tool-result-table-scroll th {
  position: sticky;
  top: 0;
  background: var(--db-light-color);
  z-index: 1;
  font-size: 0.8rem;
  white-space: nowrap;
}
.tool-result-table-scroll td { font-size: 0.8rem; }
.cell-clamp { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.tool-result-raw {
  margin: 0.75rem 0 0;
  padding: 0.75rem;
  max-height: 260px;
  overflow: auto;
  border-radius: 4px;
  background: var(--db-bg-soft4);
  font-size: 0.78rem;
}
</style>
