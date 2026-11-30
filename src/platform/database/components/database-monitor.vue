<template>
  <div class="database-monitor">
    <div class="monitor-header">
      <div class="monitor-title">
        <i class="bi bi-activity"></i>
        <span>{{ $t('monitor.title') }}</span>
      </div>
      <div class="monitor-controls">
        <select v-model="selectedConnection" class="connection-select" @change="onConnectionChange">
          <option value="">{{ $t('monitor.selectConnection') }}</option>
          <option v-for="connection in connections" :key="connection.id" :value="connection.id">
            {{ connection.name }}
          </option>
        </select>
        <button class="btn-refresh" @click="refreshData" :disabled="!selectedConnection">
          <i class="bi bi-arrow-clockwise" :class="{ 'spin': isRefreshing }"></i>
          <span>{{ $t('monitor.refresh') }}</span>
        </button>
        <div class="auto-refresh">
          <input type="checkbox" id="autoRefresh" v-model="autoRefresh" @change="toggleAutoRefresh">
          <label for="autoRefresh">{{ $t('monitor.autoRefresh') }}</label>
          <select v-model.number="refreshInterval" @change="updateRefreshInterval">
            <option :value="5000">{{ $t('monitor.interval5s') }}</option>
            <option :value="10000">{{ $t('monitor.interval10s') }}</option>
            <option :value="30000">{{ $t('monitor.interval30s') }}</option>
            <option :value="60000">{{ $t('monitor.interval1m') }}</option>
          </select>
        </div>
      </div>
    </div>

    <div class="monitor-content" v-if="selectedConnection">
      <!-- 状态概览 -->
      <div class="status-overview">
        <div class="status-card status-connection">
          <div class="status-icon" :class="connectionStatus?.status">
            <i :class="getStatusIcon(connectionStatus?.status)"></i>
          </div>
          <div class="status-info">
            <div class="status-title">{{ $t('monitor.connectionStatus') }}</div>
            <div class="status-value">{{ getStatusText(connectionStatus?.status) }}</div>
            <div class="status-detail">{{ connectionStatus?.uptime || '-' }}</div>
          </div>
        </div>

        <div class="status-card status-performance">
          <div class="status-icon">
            <i class="bi bi-speedometer2"></i>
          </div>
          <div class="status-info">
            <div class="status-title">{{ $t('monitor.responseTime') }}</div>
            <div class="status-value">
              {{ connectionStatus?.responseTime != null ? connectionStatus.responseTime + 'ms' : '—' }}
            </div>
            <div class="status-detail">
              {{ connectionStatus?.responseTime != null ? getPerformanceLevel(connectionStatus.responseTime) : $t('monitor.noMetricData') }}
            </div>
          </div>
        </div>

        <div class="status-card status-queries">
          <div class="status-icon">
            <i class="bi bi-graph-up"></i>
          </div>
          <div class="status-info">
            <div class="status-title">{{ $t('monitor.activeQueries') }}</div>
            <div class="status-value">{{ connectionStatus?.activeQueries ?? '—' }}</div>
            <div class="status-detail">
              {{ connectionStatus?.activeQueries != null
                ? (connectionStatus.totalQueries != null
                  ? $t('monitor.totalQueries', { n: connectionStatus.totalQueries })
                  : $t('monitor.noMetricData'))
                : $t('monitor.noMetricData') }}
            </div>
          </div>
        </div>

        <div class="status-card status-storage">
          <div class="status-icon">
            <i class="bi bi-hdd"></i>
          </div>
          <div class="status-info">
            <div class="status-title">{{ $t('monitor.storageUsage') }}</div>
            <div class="status-value">{{ storageText }}</div>
            <div class="status-detail">{{ storageDetail }}</div>
          </div>
        </div>
      </div>

      <!-- 性能图表 -->
      <div class="charts-section">
        <div class="chart-container">
          <div class="chart-header">
            <h3>{{ $t('monitor.tableCountByDatabase') }}</h3>
            <div class="chart-controls">
              <button 
                v-for="range in timeRanges" 
                :key="range.value"
                class="range-btn"
                :class="{ active: selectedTimeRange === range.value }"
                @click="selectedTimeRange = range.value"
              >
                {{ range.label }}
              </button>
            </div>
          </div>
          <div class="chart-content">
            <div ref="performanceChart" class="echart-container"></div>
          </div>
        </div>

        <div class="chart-container">
          <div class="chart-header">
            <h3>{{ $t('monitor.procedureCountByDatabase') }}</h3>
          </div>
          <div class="chart-content">
            <div ref="connectionsChart" class="echart-container"></div>
          </div>
        </div>
      </div>

      <!-- 慢查询列表 -->
      <div class="slow-queries-section">
        <div class="section-header">
          <h3>{{ $t('monitor.slowQueryAnalysis') }}</h3>
          <button class="btn-clear" @click="clearSlowQueries" v-if="slowQueries.length > 0">
            <i class="bi bi-trash"></i>
            <span>{{ $t('monitor.clearRecords') }}</span>
          </button>
        </div>
        
        <div class="queries-table-wrapper">
          <div class="query-error" v-if="slowQueryError">
            <i class="bi bi-exclamation-triangle"></i>
            <span>{{ slowQueryError }}</span>
          </div>
          <table class="queries-table" v-else-if="slowQueries.length > 0">
            <thead>
              <tr>
                <th>{{ $t('monitor.thTime') }}</th>
                <th>{{ $t('monitor.thExecTime') }}</th>
                <th>{{ $t('monitor.thQueryType') }}</th>
                <th>{{ $t('monitor.thQuerySQL') }}</th>
                <th>{{ $t('monitor.thOperation') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="query in slowQueries" :key="query.id">
                <td>{{ formatTime(query.timestamp) }}</td>
                <td>
                  <span class="execution-time" :class="getExecutionTimeClass(query.durationMs)">
                    {{ query.durationMs != null ? query.durationMs + 'ms' : '—' }}
                  </span>
                  <span v-if="query.success === false" class="query-failed" :title="query.errorMessage">
                    <i class="bi bi-exclamation-circle"></i>
                    {{ $t('monitor.failed') }}
                  </span>
                </td>
                <td>
                  <span class="query-type" :class="String(query.type || 'other').toLowerCase()">
                    {{ queryTypeText(query.type) }}
                  </span>
                </td>
                <td class="query-sql" :title="query.sql">
                  {{ truncateSql(query.sql) }}
                </td>
                <td>
                  <button class="btn-analyze" @click="analyzeQuery(query)">
                    <i class="bi bi-search"></i>
                    {{ $t('monitor.analyzeBtn') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          
          <div class="empty-state" v-else>
            <i class="bi bi-check-circle"></i>
            <p>{{ $t('monitor.noSlowQueries') }}</p>
            <small>{{ $t('monitor.slowQueryUnavailable') }}</small>
          </div>
        </div>

        <query-plan-view v-if="analysisResult" :result="analysisResult" @close="analysisResult = null" />
      </div>

      <!-- 资源使用详情 -->
      <div class="resources-section">
        <div class="section-header">
          <h3>{{ $t('monitor.resourceUsage') }}</h3>
        </div>

        <div v-if="resourceError" class="resources-empty resource-error">
          <i class="bi bi-exclamation-triangle"></i>
          <span>{{ resourceError }}</span>
        </div>

        <div v-else-if="hasResourceData" class="resources-grid">
          <div class="resource-item">
            <div class="resource-label">{{ $t('monitor.activeQueries') }}</div>
            <div class="resource-value">
              <span>{{ resourceDisplay.activeConnections }}</span>
            </div>
          </div>
          <div class="resource-item">
            <div class="resource-label">{{ $t('monitor.storageUsage') }}</div>
            <div class="resource-value">
              <span>{{ resourceDisplay.databaseSize }}</span>
            </div>
          </div>
          <div class="resource-item">
            <div class="resource-label">{{ $t('monitor.tableCount') }}</div>
            <div class="resource-value">
              <span>{{ resourceDisplay.tableCount }}</span>
            </div>
          </div>
          <div class="resource-item">
            <div class="resource-label">{{ $t('monitor.slowQueryAnalysis') }}</div>
            <div class="resource-value">
              <span>{{ resourceDisplay.slowQuerySamples }}</span>
            </div>
          </div>
          <div v-for="item in resourceNotes" :key="item" class="resource-item">
            <div class="resource-label">{{ $t('monitor.noMetricData') }}</div>
            <div class="resource-value">
              <span>{{ item }}</span>
            </div>
          </div>
        </div>

        <div v-else class="resources-empty">
          <i class="bi bi-info-circle"></i>
          <span>{{ $t('monitor.resourcesUnavailable') }}</span>
        </div>
      </div>
    </div>

    <!-- 空状态 -->
    <div class="empty-state" v-else>
      <i class="bi bi-diagram-3"></i>
      <h3>{{ $t('monitor.emptyTitle') }}</h3>
      <p>{{ $t('monitor.emptyDesc') }}</p>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue';
import { useI18n } from 'vue-i18n';
import { ConnectionService, DatabaseService } from '@/service/database';
import type { ConnectionEntity } from '@/typings/database';
import * as echarts from 'echarts';
import { chartTheme, onThemeChange } from '../utils/theme';
import { modal } from '@/utils/modal';
import QueryPlanView from './query-plan-view.vue';

const { t, te, locale } = useI18n();

const connectionService = new ConnectionService();
const databaseService = new DatabaseService();

interface DatabaseMetric {
  name: string;
  tableCount: number;
  procedureCount: number;
  size: any;
}

// 响应式数据
const selectedConnection = ref('');
const connections = ref<ConnectionEntity[]>([]);
const connectionStatus = ref<any>(null);
const slowQueries = ref<any[]>([]);
const resourceMetrics = ref<any>(null);
const dbMetrics = ref<DatabaseMetric[]>([]);
const slowQueryError = ref('');
const resourceError = ref('');
const analysisResult = ref<any>(null);

const isRefreshing = ref(false);
const autoRefresh = ref(true);
const refreshInterval = ref(10000);
const selectedTimeRange = ref('1h');
const refreshTimer = ref<any>(null);

// 图表相关
const performanceChart = ref<HTMLDivElement>();
const connectionsChart = ref<HTMLDivElement>();
const performanceChartInstance = ref<echarts.ECharts | null>(null);
const connectionsChartInstance = ref<echarts.ECharts | null>(null);

const timeRanges = computed(() => [
  { label: t('monitor.timeRange1h'), value: '1h' },
  { label: t('monitor.timeRange6h'), value: '6h' },
  { label: t('monitor.timeRange24h'), value: '24h' },
  { label: t('monitor.timeRange7d'), value: '7d' }
]);

function parseSizeToBytes(value: any): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^([\d.]+)\s*(B|KB|MB|GB|TB)$/i);
  if (!match) return null;
  const multipliers: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4
  };
  const amount = match[1];
  const unit = match[2];
  if (!amount || !unit) return null;
  const multiplier = multipliers[unit.toUpperCase()];
  if (!multiplier) return null;
  const num = Number(amount);
  return Number.isFinite(num) ? num * multiplier : null;
}

const storageText = computed(() => {
  const sizes = dbMetrics.value
    .map((metric) => parseSizeToBytes(metric.size))
    .filter((size): size is number => size !== null);
  if (sizes.length > 0) return formatBytes(sizes.reduce((sum, size) => sum + size, 0));
  const raw = dbMetrics.value.find((metric) => metric.size !== null && metric.size !== '')?.size;
  return raw ? String(raw) : '—';
});

const storageDetail = computed(() => {
  if (dbMetrics.value.length === 0) return t('monitor.storageNoStats');
  return t('monitor.storageSource', { n: dbMetrics.value.length });
});

// 方法
async function loadConnections() {
  try {
    const response = await connectionService.getAllConnections();
    connections.value = (response as any)?.data || [];
  } catch (error) {
    console.error('加载连接列表失败:', error);
  }
}

function reasonText(reason?: string, code?: string): string {
  if (code) {
    const key = `monitor.reason.${code}`;
    if (te(key)) return t(key);
  }
  return reason || t('monitor.reason.UNKNOWN');
}

function queryTypeText(type?: string): string {
  const key = `monitor.queryType.${String(type || 'other').toLowerCase()}`;
  return te(key) ? t(key) : String(type || t('monitor.queryType.other'));
}

const resourceDisplay = computed(() => {
  const metrics = resourceMetrics.value;
  const active = metrics?.activeConnections;
  const size = metrics?.databaseSizeBytes;
  const tables = metrics?.tableCount;
  const slow = metrics?.slowQueries;
  return {
    tableCount: tables?.supported
      ? String(tables.value ?? 0)
      : (tables?.reason || tables?.reasonCode
        ? t('monitor.metricUnavailable', {
          name: t('monitor.tableCount'),
          reason: reasonText(tables.reason, tables.reasonCode)
        })
        : '—'),
    slowQuerySamples: slow?.supported ? String(slow.value?.sampleCount ?? 0) : '—',
    activeConnections: active?.supported
      ? String(active.value ?? 0)
      : (active?.reason || active?.reasonCode
        ? t('monitor.metricUnavailable', {
          name: t('monitor.activeQueries'),
          reason: reasonText(active.reason, active.reasonCode)
        })
        : '—'),
    databaseSize: size?.supported
      ? formatBytes(size.value)
      : (size?.reason || size?.reasonCode
        ? t('monitor.metricUnavailable', {
          name: t('monitor.storageUsage'),
          reason: reasonText(size.reason, size.reasonCode)
        })
        : '—')
  };
});

const resourceNotes = computed(() => {
  const metrics = resourceMetrics.value;
  if (!metrics) return [];
  return [metrics.cpuPercent, metrics.memoryUsedBytes, metrics.networkBytesPerSec]
    .filter((item: any) => item && !item.supported && (item.reason || item.reasonCode))
    .map((item: any) => reasonText(item.reason, item.reasonCode))
    .slice(0, 3);
});

const hasResourceData = computed(() => {
  const metrics = resourceMetrics.value;
  return !!(metrics && (
    metrics.activeConnections?.supported
    || metrics.databaseSizeBytes?.supported
    || resourceNotes.value.length > 0
  ));
});

function unwrapResponse(response: any): any {
  return (response as any)?.data ?? response;
}

async function loadMonitorData() {
  if (!selectedConnection.value) return;

  isRefreshing.value = true;

  try {
    const connectionId = String(selectedConnection.value);
    const connection = connections.value.find((item) => String(item.id) === connectionId);
    connectionStatus.value = {
      status: connection?.enabled === false ? 'offline' : 'online',
      uptime: '-',
      activeQueries: null,
      responseTime: null
    };
    try {
      const slow = unwrapResponse(await databaseService.getSlowQueries(connectionId, 2000, 50));
      slowQueries.value = Array.isArray(slow) ? slow : [];
      slowQueryError.value = '';
    } catch (error: any) {
      console.warn('获取慢查询记录失败:', error);
      slowQueries.value = [];
      slowQueryError.value = error?.msg || error?.message || t('monitor.slowQueryLoadFailed');
    }

    const databasesResponse = await databaseService.getDatabases(connectionId);
    const databasesData = unwrapResponse(databasesResponse);
    const databaseNames = (Array.isArray(databasesData?.databases)
      ? databasesData.databases
      : (Array.isArray(databasesData) ? databasesData : []))
      .map((item: any) => (typeof item === 'string' ? item : item?.name))
      .filter(Boolean)
      .slice(0, 10);

    try {
      const resource = unwrapResponse(await databaseService.getResourceMetrics(connectionId, databaseNames[0]));
      resourceMetrics.value = resource || null;
      resourceError.value = '';
      if (resource?.activeConnections?.supported) {
        connectionStatus.value.activeQueries = resource.activeConnections.value;
      }
    } catch (error: any) {
      console.warn('获取资源指标失败:', error);
      resourceMetrics.value = null;
      resourceError.value = error?.msg || error?.message || t('monitor.resourceLoadFailed');
    }

    const metrics = await Promise.all(databaseNames.map(async (name: string) => {
      let tableCount = 0;
      let procedureCount = 0;
      let size: any = null;

      try {
        const tablesResponse = await databaseService.getTables(connectionId, name);
        const tablesData = unwrapResponse(tablesResponse);
        const tables = Array.isArray(tablesData?.tables) ? tablesData.tables : (Array.isArray(tablesData) ? tablesData : []);
        tableCount = tables.length;
      } catch (error) {
        console.warn(`获取 ${name} 表列表失败:`, error);
      }

      try {
        const statsResponse = await databaseService.getDatabaseStats(connectionId, name);
        const statsData = unwrapResponse(statsResponse);
        const stats = statsData?.stats ?? statsData;
        if (stats && typeof stats === 'object') {
          size = stats.size ?? null;
          if (stats.tableCount !== undefined) tableCount = Number(stats.tableCount) || tableCount;
        }
      } catch (error) {
        console.warn(`获取 ${name} 统计信息失败:`, error);
      }

      try {
        const proceduresResponse = await databaseService.getProcedures(connectionId, name);
        const proceduresData = unwrapResponse(proceduresResponse);
        const procedures = Array.isArray(proceduresData?.procedures)
          ? proceduresData.procedures
          : (Array.isArray(proceduresData) ? proceduresData : []);
        procedureCount = procedures.length;
      } catch (error) {
        console.warn(`获取 ${name} 存储过程失败:`, error);
      }

      return { name, tableCount, procedureCount, size };
    }));

    dbMetrics.value = metrics;
    updateCharts();
  } catch (error) {
    console.error('加载监控数据失败:', error);
    dbMetrics.value = [];
    updateCharts();
  } finally {
    isRefreshing.value = false;
  }
}

async function refreshData() {
  await loadMonitorData();
}

function toggleAutoRefresh() {
  if (autoRefresh.value) {
    startAutoRefresh();
  } else {
    stopAutoRefresh();
  }
}

function updateRefreshInterval() {
  if (autoRefresh.value) {
    stopAutoRefresh();
    startAutoRefresh();
  }
}

function startAutoRefresh() {
  refreshTimer.value = setInterval(() => {
    loadMonitorData();
  }, refreshInterval.value);
}

function stopAutoRefresh() {
  if (refreshTimer.value) {
    clearInterval(refreshTimer.value);
    refreshTimer.value = null;
  }
}

function updateCharts() {
  nextTick(() => {
    initCharts();
    updatePerformanceChart();
    updateConnectionsChart();
  });
}

let resizeHandler: (() => void) | null = null;

function initCharts() {
  if (performanceChart.value && !performanceChartInstance.value) {
    performanceChartInstance.value = echarts.init(performanceChart.value);
  }

  if (connectionsChart.value && !connectionsChartInstance.value) {
    connectionsChartInstance.value = echarts.init(connectionsChart.value);
  }

  // 只注册一次，卸载时通过 onUnmounted 移除，避免重复挂载累积监听器
  if (!resizeHandler) {
    resizeHandler = () => {
      performanceChartInstance.value?.resize();
      connectionsChartInstance.value?.resize();
    };
    window.addEventListener('resize', resizeHandler);
  }
}

function updatePerformanceChart() {
  if (!performanceChartInstance.value) return;

  const categories = dbMetrics.value.map((metric) => metric.name);
  const data = dbMetrics.value.map((metric) => metric.tableCount);
  const ct = chartTheme();
  const hasData = categories.length > 0;
  const option: echarts.EChartsOption = {
    // 图表是 canvas 绘制，不吃 CSS 变量：文字/轴线/网格色必须显式注入，否则暗色下几乎不可见
    textStyle: ct.textStyle,
    graphic: hasData ? undefined : [{
      type: 'text',
      left: 'center',
      top: 'middle',
      style: { text: t('monitor.chartNoData'), fill: ct.axisLabel.color }
    }],
    tooltip: {
      trigger: 'axis',
      backgroundColor: ct.tooltip.backgroundColor,
      borderColor: ct.tooltip.borderColor,
      textStyle: ct.tooltip.textStyle,
      formatter: (params: any) => {
        const p = params[0];
        return p.name + '<br/>' + t('monitor.tableCountTooltip', { n: p.value });
      }
    },
    grid: {
      left: '3%',
      right: '4%',
      bottom: '3%',
      containLabel: true
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: categories,
      axisLabel: ct.axisLabel,
      axisLine: ct.axisLine
    },
    yAxis: {
      type: 'value',
      name: t('monitor.tableCount'),
      nameTextStyle: { color: ct.axisLabel.color },
      min: 0,
      max: hasData ? Math.max(5, ...data) * 1.2 : 5,
      axisLabel: ct.axisLabel,
      axisLine: ct.axisLine,
      splitLine: ct.splitLine
    },
    series: [
      {
        name: t('monitor.tableCount'),
        type: 'line',
        smooth: true,
        data: data,
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(102, 126, 234, 0.5)' },
            { offset: 1, color: 'rgba(102, 126, 234, 0.1)' }
          ])
        },
        lineStyle: {
          color: '#667eea',
          width: 2
        },
        itemStyle: {
          color: '#667eea'
        }
      }
    ]
  };

  performanceChartInstance.value.setOption(option, true);
}

function updateConnectionsChart() {
  if (!connectionsChartInstance.value) return;

  const categories = dbMetrics.value.map((metric) => metric.name);
  const data = dbMetrics.value.map((metric) => metric.procedureCount);
  const ct = chartTheme();
  const hasData = categories.length > 0;
  const option: echarts.EChartsOption = {
    textStyle: ct.textStyle,
    graphic: hasData ? undefined : [{
      type: 'text',
      left: 'center',
      top: 'middle',
      style: { text: t('monitor.chartNoData'), fill: ct.axisLabel.color }
    }],
    tooltip: {
      trigger: 'axis',
      backgroundColor: ct.tooltip.backgroundColor,
      borderColor: ct.tooltip.borderColor,
      textStyle: ct.tooltip.textStyle,
      formatter: (params: any) => {
        const p = params[0];
        return p.name + '<br/>' + t('monitor.procedureCountTooltip', { n: p.value });
      }
    },
    grid: {
      left: '3%',
      right: '4%',
      bottom: '3%',
      containLabel: true
    },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: ct.axisLabel,
      axisLine: ct.axisLine
    },
    yAxis: {
      type: 'value',
      name: t('monitor.procedureCount'),
      nameTextStyle: { color: ct.axisLabel.color },
      min: 0,
      max: hasData ? Math.max(5, ...data) * 1.2 : 5,
      axisLabel: ct.axisLabel,
      axisLine: ct.axisLine,
      splitLine: ct.splitLine
    },
    series: [
      {
        name: t('monitor.procedureCount'),
        type: 'bar',
        data: data,
        itemStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: '#10b981' },
            { offset: 1, color: '#059669' }
          ]),
          borderRadius: [4, 4, 0, 0]
        },
        barWidth: '60%'
      }
    ]
  };

  connectionsChartInstance.value.setOption(option, true);
}

async function clearSlowQueries() {
  const connectionId = String(selectedConnection.value || '');
  if (!connectionId) return;
  try {
    await databaseService.clearSlowQueries(connectionId);
    slowQueries.value = [];
  } catch (error: any) {
    modal.error(error.msg || error.message || t('monitor.clearFailed'));
  }
}

async function onConnectionChange() {
  analysisResult.value = null;
  await loadMonitorData();
}

async function analyzeQuery(query: any) {
  const connectionId = String(selectedConnection.value || '');
  if (!connectionId) return;
  analysisResult.value = null;
  try {
    const result = unwrapResponse(await databaseService.analyzeQueryPlan(connectionId, query.sql, query.database));
    if (!result?.supported) {
      await modal.info(result?.reasonCode || result?.reason
        ? reasonText(result.reason, result.reasonCode)
        : t('monitor.explainUnsupported'));
      return;
    }
    analysisResult.value = result;
    await nextTick();
    document.querySelector('.query-plan-view')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error: any) {
    modal.error(error.msg || error.message || t('monitor.explainFailed'));
  }
}

function getStatusIcon(status?: string): string {
  switch (status) {
    case 'online': return 'bi-check-circle';
    case 'offline': return 'bi-x-circle';
    case 'warning': return 'bi-exclamation-triangle';
    default: return 'bi-question-circle';
  }
}

function getStatusText(status?: string): string {
  switch (status) {
    case 'online': return t('monitor.statusOnline');
    case 'offline': return t('monitor.statusOffline');
    case 'warning': return t('monitor.statusWarning');
    default: return t('monitor.statusUnknown');
  }
}

function getPerformanceLevel(responseTime?: number): string {
  if (!responseTime) return '-';
  if (responseTime < 50) return t('monitor.perfExcellent');
  if (responseTime < 100) return t('monitor.perfGood');
  if (responseTime < 200) return t('monitor.perfAverage');
  return t('monitor.perfSlow');
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return Math.round(bytes / Math.pow(1024, i) * 100) / 100 + ' ' + sizes[i];
}

function formatTime(timestamp: string | number | Date): string {
  return new Date(timestamp).toLocaleString(locale.value);
}

function getExecutionTimeClass(time?: number): string {
  if (typeof time !== 'number' || !Number.isFinite(time)) return 'good';
  if (time < 1000) return 'good';
  if (time < 2000) return 'warning';
  return 'critical';
}

function truncateSql(sql: string, maxLength = 50): string {
  if (sql.length <= maxLength) return sql;
  return sql.substring(0, maxLength) + '...';
}

// 生命周期
let offTheme: (() => void) | null = null;

onMounted(() => {
  loadConnections();
  if (autoRefresh.value) {
    startAutoRefresh();
  }
  // 主题切换后重画图表（canvas 不会自动跟随 CSS 变量）
  offTheme = onThemeChange(() => {
    updatePerformanceChart();
    updateConnectionsChart();
  });
});

onUnmounted(() => {
  stopAutoRefresh();
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler);
    resizeHandler = null;
  }
  offTheme?.();
});
</script>

<style scoped>
.database-monitor {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--db-surface);
  border-radius: 12px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  overflow: hidden;
}

.monitor-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem 1.5rem;
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-border) 100%);
  border-bottom: 1px solid var(--db-gray-medium);
}

.monitor-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 600;
  color: var(--db-dark-color);
  font-size: 1.1rem;
}

.monitor-controls {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.connection-select {
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  min-width: 200px;
  font-size: 0.875rem;
}

.btn-refresh {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-refresh:hover:not(:disabled) {
  background: var(--db-bg-soft);
  transform: translateY(-1px);
}

.btn-refresh:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-refresh .spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.auto-refresh {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  color: var(--db-text-body);
}

.auto-refresh select {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--db-border-light);
  border-radius: 4px;
  font-size: 0.75rem;
}

.monitor-content {
  flex: 1;
  overflow-y: auto;
  padding: 1.5rem;
}

/* 状态概览 */
.status-overview {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 1rem;
  margin-bottom: 2rem;
}

.status-card {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 1.25rem;
  background: var(--db-surface);
  border: 1px solid var(--db-border-gray);
  border-radius: 12px;
  transition: all 0.2s ease;
}

.status-card:hover {
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  transform: translateY(-2px);
}

.status-icon {
  width: 48px;
  height: 48px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--db-on-accent);
  font-size: 1.25rem;
}

.status-icon.online {
  background: var(--db-accent-color);
}

.status-icon.offline {
  background: var(--db-danger-color);
}

.status-icon.warning {
  background: var(--db-warning-color);
}

.status-icon:not([class*="online"]):not([class*="offline"]):not([class*="warning"]) {
  background: var(--db-primary-color);
}

.status-info {
  flex: 1;
}

.status-title {
  font-size: 0.875rem;
  color: var(--db-darker-color);
  margin-bottom: 0.25rem;
}

.status-value {
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--db-dark-color);
  margin-bottom: 0.25rem;
}

.status-detail {
  font-size: 0.75rem;
  color: var(--db-gray-dark);
}

/* 图表区域 */
.charts-section {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 1.5rem;
  margin-bottom: 2rem;
}

.chart-container {
  background: var(--db-surface);
  border: 1px solid var(--db-border-gray);
  border-radius: 12px;
  padding: 1.5rem;
}

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.chart-header h3 {
  font-size: 1.125rem;
  font-weight: 600;
  color: var(--db-dark-color);
  margin: 0;
}

.chart-controls {
  display: flex;
  gap: 0.25rem;
}

.range-btn {
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--db-border-gray);
  background: var(--db-surface);
  border-radius: 6px;
  font-size: 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.range-btn:hover {
  background: var(--db-bg-soft);
}

.range-btn.active {
  background: #667eea;
  color: var(--db-on-accent);
  border-color: #667eea;
}

.chart-content {
  height: 300px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.echart-container {
  width: 100%;
  height: 100%;
}

/* 慢查询部分 */
.slow-queries-section {
  background: var(--db-surface);
  border: 1px solid var(--db-border-gray);
  border-radius: 12px;
  padding: 1.5rem;
  margin-bottom: 2rem;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
}

.section-header h3 {
  font-size: 1.125rem;
  font-weight: 600;
  color: var(--db-dark-color);
  margin: 0;
}

.btn-clear {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.5rem 1rem;
  border: 1px solid var(--db-border-light);
  border-radius: 8px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.875rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-clear:hover {
  background: var(--db-bg-soft);
}

.queries-table-wrapper {
  overflow-x: auto;
}

.queries-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.875rem;
}

.queries-table th {
  background: var(--db-light-color);
  padding: 0.75rem;
  text-align: left;
  font-weight: 600;
  color: var(--db-text-body);
  border-bottom: 2px solid var(--db-border-gray);
}

.queries-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--db-bg-soft);
}

.execution-time {
  font-weight: 600;
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
}

.execution-time.good {
  color: #10b981;
  background: var(--db-success-bg);
}

.execution-time.warning {
  color: #f59e0b;
  background: var(--db-warning-bg);
}

.execution-time.critical {
  color: #ef4444;
  background: var(--db-danger-bg);
}

.query-type {
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  font-weight: 600;
  color: var(--db-on-accent);
  font-size: 0.75rem;
}

.query-type.select { background: #3b82f6; }
.query-type.write { background: #f59e0b; }
.query-type.ddl { background: #8b5cf6; }
.query-type.other { background: var(--db-gray-dark); }
.query-type.insert { background: #10b981; }
.query-type.update { background: #f59e0b; }
.query-type.delete { background: #ef4444; }

.query-error,
.query-failed,
.resource-error {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: #ef4444;
  font-size: 0.875rem;
}

.query-error {
  padding: 2rem 1rem;
  justify-content: center;
}

.query-failed {
  margin-left: 0.5rem;
  font-size: 0.75rem;
}

.query-sql {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 0.8rem;
}

.btn-analyze {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--db-border-light);
  border-radius: 4px;
  background: var(--db-surface);
  color: var(--db-text-body);
  font-size: 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-analyze:hover {
  background: var(--db-bg-soft);
}

/* 空状态 */
.empty-state {
  text-align: center;
  padding: 3rem 2rem;
  color: var(--db-darker-color);
}

.empty-state i {
  font-size: 3rem;
  margin-bottom: 1rem;
  color: var(--db-text-faint);
}

.empty-state h3 {
  font-size: 1.25rem;
  margin-bottom: 0.5rem;
  color: var(--db-text-body);
}

.empty-state p {
  margin: 0;
  font-size: 0.875rem;
}

.empty-state small {
  font-size: 0.75rem;
  color: var(--db-gray-dark);
}

/* 资源使用部分 */
.resources-section {
  background: var(--db-surface);
  border: 1px solid var(--db-border-gray);
  border-radius: 12px;
  padding: 1.5rem;
}

.resources-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 1.5rem;
}

.resources-empty {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 1.5rem;
  border: 1px dashed var(--db-border-gray);
  border-radius: 8px;
  color: var(--db-darker-color);
  font-size: 0.875rem;
}

.resource-item {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.resource-label {
  font-size: 0.875rem;
  color: var(--db-darker-color);
  font-weight: 600;
}

.resource-value {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.resource-bar {
  flex: 1;
  height: 8px;
  background: var(--db-bg-soft);
  border-radius: 4px;
  overflow: hidden;
}

.resource-fill {
  height: 100%;
  transition: width 0.3s ease;
}

.resource-fill.cpu { background: var(--db-info-color); }
.resource-fill.memory { background: var(--db-accent-color); }
.resource-fill.disk { background: var(--db-warning-color); }
.resource-fill.network { background: #8b5cf6; }

.resource-value span {
  font-weight: 600;
  color: var(--db-dark-color);
  min-width: 40px;
  text-align: right;
}

/* 响应式设计 */
@media (max-width: 1024px) {
  .charts-section {
    grid-template-columns: 1fr;
  }
  
  .status-overview {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 768px) {
  .monitor-header {
    flex-direction: column;
    gap: 1rem;
    align-items: stretch;
  }
  
  .monitor-controls {
    flex-wrap: wrap;
  }
  
  .connection-select {
    width: 100%;
  }
  
  .status-overview {
    grid-template-columns: 1fr;
  }
  
  .resources-grid {
    grid-template-columns: 1fr;
  }
  
  .monitor-content {
    padding: 1rem;
  }
  
  .queries-table {
    font-size: 0.75rem;
  }
  
  .queries-table th,
  .queries-table td {
    padding: 0.5rem;
  }
}
</style>