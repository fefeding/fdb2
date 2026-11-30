<template>
  <div class="query-plan-view" v-if="result">
    <div class="plan-header">
      <div class="plan-title">
        <i class="bi bi-diagram-3"></i>
        <span>{{ $t('monitor.analysis.title') }}</span>
        <span class="plan-dialect" v-if="result.dialect">{{ result.dialect }}</span>
      </div>
      <button class="plan-close" :title="$t('monitor.analysis.close')" @click="emit('close')">
        <i class="bi bi-x-lg"></i>
      </button>
    </div>

    <div class="plan-sql" v-if="result.sql">{{ result.sql }}</div>

    <div class="plan-summary" v-if="result.slowQuery || result.planStats">
      <span v-if="result.planStats">
        {{ $t('monitor.analysis.nodes', { n: result.planStats.nodeCount }) }}
      </span>
      <span v-if="result.slowQuery">
        {{ $t('monitor.analysis.samples', { n: result.slowQuery.count }) }} ·
        {{ $t('monitor.analysis.maxMs', { n: result.slowQuery.maxMs }) }}
      </span>
      <span v-if="result.issues?.length" class="plan-issue-count">
        {{ $t('monitor.analysis.issues', { n: result.issues.length }) }}
      </span>
    </div>

    <div class="plan-columns">
      <div class="plan-panel">
        <h4>{{ $t('monitor.analysis.tree') }}</h4>
        <div class="plan-tree" v-if="flatNodes.length">
          <div
            v-for="entry in flatNodes"
            :key="entry.node.id"
            class="plan-node"
            :class="{ 'has-issue': entry.node.issues?.length }"
            :style="{ paddingLeft: (12 + entry.depth * 20) + 'px' }"
          >
            <button
              v-if="entry.hasChildren"
              class="plan-toggle"
              @click="toggle(entry.node.id)"
              :aria-label="$t('monitor.analysis.toggle')"
            >
              <i :class="collapsed.has(entry.node.id) ? 'bi bi-chevron-right' : 'bi bi-chevron-down'"></i>
            </button>
            <span v-else class="plan-toggle-placeholder"></span>
            <i class="bi bi-arrow-return-right plan-node-icon"></i>
            <span class="plan-node-label">{{ entry.node.label }}</span>
            <span class="plan-node-metrics" v-if="entry.node.estimatedRows != null">
              ~{{ formatNumber(entry.node.estimatedRows) }} {{ $t('monitor.analysis.rows') }}
            </span>
            <span class="plan-node-metrics" v-if="entry.node.cost != null">
              {{ $t('monitor.analysis.cost') }} {{ formatNumber(entry.node.cost) }}
            </span>
            <span
              v-for="issue in entry.node.issues || []"
              :key="issue.kind + issue.message"
              class="plan-badge"
              :class="issue.severity"
              :title="issueText(issue)"
            >
              <i class="bi bi-exclamation-triangle"></i>
              {{ issueKindText(issue.kind) }}
            </span>
            <div class="plan-node-detail" v-if="entry.node.detail && !collapsed.has(entry.node.id)">
              {{ entry.node.detail }}
            </div>
          </div>
        </div>
        <div class="plan-empty" v-else>
          <i class="bi bi-info-circle"></i>
          {{ $t('monitor.analysis.noTree') }}
          <details v-if="result.plan">
            <summary>{{ $t('monitor.analysis.rawPlan') }}</summary>
            <pre>{{ formatRaw(result.plan) }}</pre>
          </details>
        </div>
      </div>

      <div class="plan-panel">
        <h4>{{ $t('monitor.analysis.suggestions') }}</h4>
        <div v-if="result.suggestions?.length" class="suggestion-list">
          <div v-for="item in result.suggestions" :key="item.id" class="suggestion-card" :class="item.severity">
            <div class="suggestion-head">
              <span class="suggestion-severity" :class="item.severity">{{ severityText(item.severity) }}</span>
              <span class="suggestion-title">{{ item.title }}</span>
            </div>
            <div class="suggestion-reason">{{ item.reason }}</div>
            <div class="suggestion-columns" v-if="item.columns?.length">
              <code v-for="column in item.columns" :key="column">{{ column }}</code>
            </div>
            <div class="suggestion-ddl" v-if="item.createSql">
              <code>{{ item.createSql }}</code>
              <button class="ddl-copy" @click="copyDdl(item.createSql, item.id)">
                <i :class="copiedId === item.id ? 'bi bi-check-lg' : 'bi bi-clipboard'"></i>
                {{ copiedId === item.id ? $t('monitor.analysis.copied') : $t('monitor.analysis.copy') }}
              </button>
            </div>
            <div class="suggestion-hint" v-else>{{ $t('monitor.analysis.ddlHint') }}</div>
          </div>
        </div>
        <div class="plan-empty" v-else>
          <i class="bi bi-check-circle"></i>
          {{ $t('monitor.analysis.noSuggestions') }}
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{ result: any }>();
const emit = defineEmits<{ close: [] }>();
const { t, te } = useI18n();

const collapsed = reactive(new Set<string>());
const copiedId = ref('');

function toggle(id: string) {
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
}

const flatNodes = computed(() => {
  const output: Array<{ node: any; depth: number; hasChildren: boolean }> = [];
  const visit = (node: any, depth: number) => {
    if (!node || output.length >= 300) return;
    output.push({ node, depth, hasChildren: Array.isArray(node.children) && node.children.length > 0 });
    if (!collapsed.has(node.id)) (node.children || []).forEach((child: any) => visit(child, depth + 1));
  };
  visit(props.result?.tree, 0);
  return output;
});

function formatNumber(value: any): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return number.toLocaleString();
}

function formatRaw(plan: any): string {
  return typeof plan === 'string' ? plan : JSON.stringify(plan, null, 2);
}

function translate(key: string, fallback: string): string {
  return te(key) ? t(key) : fallback;
}

function issueKindText(kind: string): string {
  return translate(`monitor.analysis.issue.${kind}`, kind);
}

function issueText(issue: any): string {
  return issue?.message || issueKindText(issue?.kind);
}

function severityText(severity: string): string {
  return translate(`monitor.analysis.severity.${severity}`, severity);
}

async function copyDdl(sql: string, id: string) {
  try {
    await navigator.clipboard.writeText(sql);
    copiedId.value = id;
    window.setTimeout(() => {
      if (copiedId.value === id) copiedId.value = '';
    }, 1500);
  } catch {
    copiedId.value = '';
  }
}
</script>

<style scoped>
.query-plan-view {
  border: 1px solid var(--db-border-gray);
  border-radius: 10px;
  background: var(--db-surface);
  margin-top: 1rem;
  overflow: hidden;
}

.plan-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--db-border-gray);
  background: var(--db-bg-soft);
}

.plan-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 600;
  color: var(--db-dark-color);
}

.plan-dialect {
  font-size: 0.7rem;
  font-weight: 500;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  background: var(--db-info-color);
  color: #fff;
  text-transform: uppercase;
}

.plan-close {
  border: none;
  background: transparent;
  color: var(--db-darker-color);
  cursor: pointer;
}

.plan-sql {
  padding: 0.75rem 1rem;
  font-family: monospace;
  font-size: 0.8rem;
  color: var(--db-darker-color);
  word-break: break-all;
  border-bottom: 1px solid var(--db-border-gray);
}

.plan-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  padding: 0.5rem 1rem;
  font-size: 0.8rem;
  color: var(--db-darker-color);
}

.plan-issue-count {
  color: var(--db-warning-color);
}

.plan-columns {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 1px;
  background: var(--db-border-gray);
}

.plan-panel {
  background: var(--db-surface);
  padding: 0.75rem 1rem 1rem;
  min-width: 0;
}

.plan-panel h4 {
  font-size: 0.9rem;
  margin: 0 0 0.75rem;
  color: var(--db-dark-color);
}

.plan-tree {
  max-height: 420px;
  overflow: auto;
  font-size: 0.8rem;
}

.plan-node {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  padding-top: 0.3rem;
  padding-bottom: 0.3rem;
  border-bottom: 1px dashed var(--db-border-gray);
}

.plan-node.has-issue {
  background: rgba(255, 193, 7, 0.06);
}

.plan-toggle,
.plan-toggle-placeholder {
  width: 18px;
  flex: none;
}

.plan-toggle {
  border: none;
  background: transparent;
  color: var(--db-darker-color);
  cursor: pointer;
  padding: 0;
}

.plan-node-icon {
  color: var(--db-info-color);
}

.plan-node-label {
  font-family: monospace;
  font-weight: 600;
  color: var(--db-dark-color);
}

.plan-node-metrics {
  color: var(--db-darker-color);
  font-size: 0.75rem;
}

.plan-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  padding: 0.05rem 0.35rem;
  border-radius: 999px;
  font-size: 0.7rem;
  border: 1px solid transparent;
}

.plan-badge.high,
.suggestion-severity.high {
  background: rgba(220, 53, 69, 0.12);
  color: #dc3545;
  border-color: rgba(220, 53, 69, 0.3);
}

.plan-badge.medium,
.suggestion-severity.medium {
  background: rgba(255, 193, 7, 0.14);
  color: #a67c00;
  border-color: rgba(255, 193, 7, 0.35);
}

.plan-badge.low,
.suggestion-severity.low {
  background: rgba(25, 135, 84, 0.1);
  color: #198754;
  border-color: rgba(25, 135, 84, 0.25);
}

.plan-node-detail {
  flex-basis: 100%;
  padding-left: 1.5rem;
  color: var(--db-darker-color);
  font-size: 0.72rem;
  word-break: break-all;
}

.plan-empty {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  color: var(--db-darker-color);
  font-size: 0.85rem;
}

.plan-empty details {
  flex-basis: 100%;
}

.plan-empty pre {
  max-height: 200px;
  overflow: auto;
  background: var(--db-bg-soft);
  padding: 0.5rem;
  border-radius: 6px;
  font-size: 0.72rem;
}

.suggestion-list {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  max-height: 420px;
  overflow: auto;
}

.suggestion-card {
  border: 1px solid var(--db-border-gray);
  border-left-width: 3px;
  border-radius: 6px;
  padding: 0.6rem 0.75rem;
}

.suggestion-card.high { border-left-color: #dc3545; }
.suggestion-card.medium { border-left-color: #ffc107; }
.suggestion-card.low { border-left-color: #198754; }

.suggestion-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.35rem;
}

.suggestion-severity {
  padding: 0.05rem 0.4rem;
  border-radius: 4px;
  font-size: 0.7rem;
  border: 1px solid transparent;
}

.suggestion-title {
  font-weight: 600;
  font-size: 0.85rem;
  color: var(--db-dark-color);
}

.suggestion-reason {
  font-size: 0.78rem;
  color: var(--db-darker-color);
}

.suggestion-columns {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin-top: 0.4rem;
}

.suggestion-columns code,
.suggestion-ddl code {
  font-family: monospace;
  font-size: 0.75rem;
  background: var(--db-bg-soft);
  padding: 0.1rem 0.35rem;
  border-radius: 4px;
}

.suggestion-ddl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.suggestion-ddl code {
  word-break: break-all;
}

.ddl-copy {
  flex: none;
  border: 1px solid var(--db-border-gray);
  background: var(--db-surface);
  color: var(--db-darker-color);
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.72rem;
  padding: 0.15rem 0.4rem;
}

.suggestion-hint {
  margin-top: 0.4rem;
  font-size: 0.72rem;
  color: var(--db-darker-color);
}

@media (max-width: 900px) {
  .plan-columns { grid-template-columns: 1fr; }
}
</style>
