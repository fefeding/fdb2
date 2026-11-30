/**
 * 进程内查询采样缓冲。
 * 只采集本进程执行过的查询，重启即清空，不写磁盘，避免把 SQL 文本持久化。
 */

export type QuerySource = 'editor' | 'internal';
export type QueryKind = 'select' | 'write' | 'ddl' | 'other';

export interface SlowQuerySample {
  id: string;
  connectionId: string;
  database?: string;
  dialect: string;
  sql: string;
  type: QueryKind;
  timestamp: string;
  durationMs: number;
  success: boolean;
  rowCount: number | null;
  errorMessage?: string;
  source: QuerySource;
}

export interface SlowQueryFilter {
  connectionId?: string;
  minDurationMs?: number;
  limit?: number;
}

const MAX_GLOBAL_SAMPLES = 1000;
const MAX_PER_CONNECTION = 200;
const MAX_SQL_LENGTH = 2000;
const MAX_ERROR_LENGTH = 1000;
const MAX_RESULT_LIMIT = 200;

/** 去掉字符串字面量和注释后再采样，避免把参数值/PII 写进内存样本。 */
export function redactSqlForMetrics(sql: string): string {
  const input = String(sql || '');
  let output = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];
    if (ch === '-' && next === '-') {
      while (i < input.length && input[i] !== '\n') i += 1;
      output += ' ';
      continue;
    }
    if (ch === '#') {
      while (i < input.length && input[i] !== '\n') i += 1;
      output += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 2;
      output += ' ';
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < input.length) {
        if (input[i] === "'") {
          if (input[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        if (input[i] === '\\') {
          i += 2;
          continue;
        }
        i += 1;
      }
      output += '?';
      continue;
    }
    output += ch;
    i += 1;
  }
  // 数字字面量同样可能是主键/业务编号，采样时一并替换为占位符。
  return output.replace(/\b\d+(?:\.\d+)?\b/g, '?').slice(0, MAX_SQL_LENGTH);
}

const samples: SlowQuerySample[] = [];
let sequence = 0;

export function recordQuery(input: Omit<SlowQuerySample, 'id' | 'timestamp'> & { timestamp?: string }): void {
  sequence += 1;
  const sample: SlowQuerySample = {
    ...input,
    id: `q${sequence}`,
    timestamp: input.timestamp || new Date().toISOString(),
    sql: redactSqlForMetrics(input.sql),
    ...(input.errorMessage ? { errorMessage: String(input.errorMessage).slice(0, MAX_ERROR_LENGTH) } : {})
  };
  samples.push(sample);

  const sameConnection = samples.filter((item) => item.connectionId === sample.connectionId);
  if (sameConnection.length > MAX_PER_CONNECTION) {
    const dropIds = new Set(sameConnection.slice(0, sameConnection.length - MAX_PER_CONNECTION).map((item) => item.id));
    for (let i = samples.length - 1; i >= 0; i -= 1) {
      const item = samples[i];
      if (item && dropIds.has(item.id)) samples.splice(i, 1);
    }
  }

  if (samples.length > MAX_GLOBAL_SAMPLES) {
    samples.splice(0, samples.length - MAX_GLOBAL_SAMPLES);
  }
}

export function listSlowQueries(filter: SlowQueryFilter = {}): SlowQuerySample[] {
  const rawMin = Number(filter.minDurationMs);
  const minDuration = Number.isFinite(rawMin) ? Math.max(0, rawMin) : 0;
  const rawLimit = Number(filter.limit);
  const limit = Number.isFinite(rawLimit) ? Math.min(MAX_RESULT_LIMIT, Math.max(1, rawLimit)) : 100;
  return samples
    .filter((sample) => (!filter.connectionId || sample.connectionId === filter.connectionId)
      && sample.durationMs >= minDuration)
    .slice()
    .sort((a, b) => (b.durationMs - a.durationMs)
      || String(b.timestamp).localeCompare(String(a.timestamp)))
    .slice(0, limit);
}

export function clearSlowQueries(connectionId?: string): number {
  const before = samples.length;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const item = samples[i];
    if (item && (!connectionId || item.connectionId === connectionId)) samples.splice(i, 1);
  }
  return before - samples.length;
}

export interface SlowQueryInsight {
  fingerprint: string;
  sql: string;
  connectionId: string;
  dialect: string;
  count: number;
  totalMs: number;
  avgMs: number;
  maxMs: number;
  p95Ms: number;
  lastSeen: string;
  successRate: number;
}

/**
 * 按已脱敏 SQL 聚合慢查询，给出"最值得优化"的查询清单。
 * 采样文本本身已把字面量替换成 ?，因此同构 SQL 会自然归到同一组。
 */
export function aggregateSlowQueries(connectionId?: string, limit = 20): SlowQueryInsight[] {
  const groups = new Map<string, SlowQuerySample[]>();
  for (const sample of samples) {
    if (connectionId && sample.connectionId !== connectionId) continue;
    const key = `${sample.connectionId}\n${sample.dialect}\n${sample.sql}`;
    const group = groups.get(key) || [];
    group.push(sample);
    groups.set(key, group);
  }
  const insights: SlowQueryInsight[] = [];
  for (const [fingerprint, group] of groups) {
    const first = group[0];
    if (!first) continue;
    const durations = group.map((item) => item.durationMs).sort((a, b) => a - b);
    const totalMs = durations.reduce((sum, value) => sum + value, 0);
    const p95Index = Math.max(0, Math.ceil(durations.length * 0.95) - 1);
    insights.push({
      fingerprint,
      sql: first.sql,
      connectionId: first.connectionId,
      dialect: first.dialect,
      count: group.length,
      totalMs: Math.round(totalMs * 100) / 100,
      avgMs: Math.round((totalMs / group.length) * 100) / 100,
      maxMs: durations[durations.length - 1] ?? 0,
      p95Ms: durations[p95Index] ?? 0,
      lastSeen: group.reduce((latest, item) => (item.timestamp > latest ? item.timestamp : latest), first.timestamp),
      successRate: Math.round((group.filter((item) => item.success).length / group.length) * 1000) / 1000
    });
  }
  return insights
    .sort((a, b) => b.totalMs - a.totalMs || b.count - a.count)
    .slice(0, Math.max(1, Math.min(100, limit)));
}
