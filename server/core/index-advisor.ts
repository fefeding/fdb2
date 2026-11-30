/**
 * 索引建议：基于慢查询 SQL、归一化执行计划和已有索引做启发式分析。
 * 只输出建议文本与候选 DDL，绝不自动执行；纯函数便于单测。
 */
import { stripSqlLiteralsAndComments } from './sql-safety';
import type { NormalizedPlan } from './query-plan';

export interface ExistingIndex {
  name?: string;
  columns?: string[];
  unique?: boolean;
  type?: string;
}

export interface IndexAdviceContext {
  dialect: string;
  sql: string;
  plan: NormalizedPlan;
  indexesByTable: Record<string, ExistingIndex[]>;
  /** 该 SQL 在本进程采样中的最高耗时，用于定级 */
  durationMs?: number;
  /** 该 SQL 在本进程采样中的出现次数 */
  sampleCount?: number;
}

export interface IndexSuggestion {
  id: string;
  kind: 'missing_index' | 'composite_index' | 'sort_index' | 'full_scan';
  severity: 'high' | 'medium' | 'low';
  table: string;
  columns: string[];
  title: string;
  reason: string;
  /** 仅关系型方言提供候选 DDL；ClickHouse 等方言需在界面手工改写 */
  createSql?: string;
  confidence: number;
}

const SQL_KEYWORDS = new Set([
  'where', 'on', 'join', 'inner', 'left', 'right', 'full', 'outer', 'cross', 'natural',
  'group', 'order', 'limit', 'offset', 'having', 'union', 'select', 'from', 'into',
  'using', 'as', 'with', 'returning', 'fetch', 'for', 'window', 'qualify', 'values', 'null',
  // ORDER BY 片段里的方向/空值排列关键字不是列引用，否则会产生假索引建议
  'by', 'asc', 'desc', 'nulls', 'first', 'last', 'distinct', 'case', 'when', 'then', 'else', 'end'
]);

function cleanIdentifier(value: string): string {
  return value.replace(/^["`\[]|["`\]]$/g, '').trim();
}

function splitQualified(value: string): { table: string; column: string } {
  const parts = value.split('.').map(cleanIdentifier).filter(Boolean);
  if (parts.length >= 2) return { table: parts[parts.length - 2] || '', column: parts[parts.length - 1] || '' };
  return { table: '', column: parts[0] || '' };
}

function normalizeColumn(value: string): string {
  return splitQualified(value).column.toLowerCase();
}

function quoteIdentifier(name: string, dialect: string): string {
  if (name.includes('.')) {
    return name.split('.').map((part) => quoteIdentifier(part, dialect)).join('.');
  }
  if (dialect === 'mysql') return `\`${name.replace(/`/g, '``')}\``;
  if (dialect === 'mssql') return `[${name.replace(/]/g, ']]')}]`;
  return `"${name.replace(/"/g, '""')}"`;
}

function renderCreateIndex(table: string, columns: string[], dialect: string): string | undefined {
  if (!['mysql', 'postgres', 'cockroachdb', 'sqlite', 'mssql', 'oracle'].includes(dialect)) return undefined;
  const bareTable = table.split('.').filter(Boolean).pop() || table;
  const name = `idx_${bareTable}_${columns.join('_')}`.replace(/[^\w]+/g, '_').slice(0, 60);
  return `CREATE INDEX ${name} ON ${quoteIdentifier(table, dialect)} (${columns.map((column) => quoteIdentifier(column, dialect)).join(', ')})`;
}

/** 解析 FROM/JOIN 的表别名，让 t.col 能归属到具体表。 */
export function extractTableAliases(sql: string): Map<string, string> {
  const structure = stripSqlLiteralsAndComments(sql);
  const aliases = new Map<string, string>();
  const identifier = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[a-z_][\\w$]*)';
  const pattern = new RegExp(`\\b(?:from|join)\\s+(${identifier}(?:\\.${identifier})?)(?:\\s+(?:as\\s+)?(${identifier}))?`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(structure)) !== null) {
    const table = splitQualified(match[1] || '').table || cleanIdentifier(match[1] || '');
    const alias = match[2] ? cleanIdentifier(match[2]) : '';
    if (table) aliases.set(table.toLowerCase(), table);
    if (alias && !SQL_KEYWORDS.has(alias.toLowerCase())) aliases.set(alias.toLowerCase(), table);
  }
  return aliases;
}

export function collectRelations(plan: NormalizedPlan): string[] {
  const result: string[] = [];
  const visit = (node: any) => {
    if (!node) return;
    if (node.relation && !result.includes(node.relation)) result.push(node.relation);
    (node.children || []).forEach(visit);
  };
  visit(plan.root);
  return result;
}

interface ExtractedColumns {
  /** 过滤/关联条件中的列，按出现顺序 */
  filterColumns: Array<{ table: string; column: string }>;
  /** ORDER BY / GROUP BY 中的列 */
  sortColumns: Array<{ table: string; column: string }>;
}

/** 从 SQL 中粗粒度提取过滤列和排序列，用于索引前缀匹配。 */
export function extractReferencedColumns(sql: string): ExtractedColumns {
  const structure = stripSqlLiteralsAndComments(sql).replace(/\s+/g, ' ');
  const aliases = extractTableAliases(sql);
  const relations = Array.from(aliases.values());
  const defaultTable = relations.length === 1 ? relations[0] : '';

  const assign = (raw: string): { table: string; column: string } | null => {
    const { table, column } = splitQualified(raw);
    if (!column || SQL_KEYWORDS.has(column.toLowerCase())) return null;
    const resolved = table ? (aliases.get(table.toLowerCase()) || table || '') : (defaultTable || '');
    return { table: resolved, column: normalizeColumn(column) };
  };

  const filterColumns: ExtractedColumns['filterColumns'] = [];
  const addFilter = (raw?: string) => {
    if (!raw) return;
    const parsed = assign(raw);
    if (parsed && !filterColumns.some((item) => item.table === parsed.table && item.column === parsed.column)) {
      filterColumns.push(parsed);
    }
  };
  // 关联条件两边都可能是驱动表，列引用需要一并捕获。
  const predicate = /([a-z_][\w$]*(?:\.[a-z_][\w$]*)?)\s*(?:!=|<>|>=|<=|=|>|<|\bIN\b|\bLIKE\b|\bBETWEEN\b|\bIS\s+(?:NOT\s+)?NULL\b)\s*([a-z_][\w$]*(?:\.[a-z_][\w$]*)?)?/gi;
  let match: RegExpExecArray | null;
  while ((match = predicate.exec(structure)) !== null) {
    addFilter(match[1]);
    addFilter(match[2]);
  }

  const sortColumns: ExtractedColumns['sortColumns'] = [];
  const tail = /\b(?:order|group)\s+by\s+([\s\S]*?)(?=\b(?:limit|offset|having|union|returning|fetch|for|window)\b|$)/gi;
  while ((match = tail.exec(structure)) !== null) {
    const namePattern = /([a-z_][\w$]*(?:\.[a-z_][\w$]*)?)/gi;
    let nameMatch: RegExpExecArray | null;
    while ((nameMatch = namePattern.exec(match[1] || '')) !== null) {
      const parsed = assign(nameMatch[1] || '');
      if (parsed && !sortColumns.some((item) => item.table === parsed.table && item.column === parsed.column)) {
        sortColumns.push(parsed);
      }
    }
  }

  return { filterColumns, sortColumns };
}

function indexColumns(index: ExistingIndex): string[] {
  return (Array.isArray(index.columns) ? index.columns : [])
    .map((column) => normalizeColumn(String(column).replace(/\(\d+\)$/, '')))
    .filter(Boolean);
}

function prefixCovered(indexes: ExistingIndex[], columns: string[]): boolean {
  if (!columns.length) return false;
  return indexes.some((index) => {
    const indexed = indexColumns(index);
    return columns.every((column, position) => indexed[position] === column);
  });
}

function firstColumnCovered(indexes: ExistingIndex[], column: string): boolean {
  return indexes.some((index) => indexColumns(index)[0] === column);
}

function severityRank(severity: IndexSuggestion['severity']): number {
  return severity === 'high' ? 0 : severity === 'medium' ? 1 : 2;
}

/**
 * 生成索引建议。候选列来自 SQL 过滤条件，是否缺失由已有索引前缀决定；
 * 执行计划里的问题（全表扫描、filesort）用于提升建议等级。
 */
export function suggestIndexes(context: IndexAdviceContext): IndexSuggestion[] {
  const { dialect, sql, plan, indexesByTable } = context;
  const suggestions: IndexSuggestion[] = [];
  const seen = new Set<string>();
  const { filterColumns, sortColumns } = extractReferencedColumns(sql);
  const planRelations = collectRelations(plan);
  const hasFullScan = plan.issues.some((issue) => issue.kind === 'full_scan');
  const hasFilesort = plan.issues.some((issue) => issue.kind === 'filesort');
  const slow = Number(context.durationMs) >= 2000 || Number(context.sampleCount) >= 5;

  const push = (suggestion: IndexSuggestion) => {
    const key = `${suggestion.kind}:${suggestion.table}:${suggestion.columns.join(',')}`;
    if (seen.has(key)) return;
    seen.add(key);
    suggestion.id = `s${suggestions.length + 1}`;
    suggestions.push(suggestion);
  };

  const byTable = new Map<string, string[]>();
  for (const item of filterColumns) {
    if (!item.table) continue;
    const list = byTable.get(item.table) || [];
    if (!list.includes(item.column)) list.push(item.column);
    byTable.set(item.table, list);
  }

  for (const [table, columns] of byTable) {
    const existing = indexesByTable[table] || [];
    const severity: IndexSuggestion['severity'] = hasFullScan && slow ? 'high' : hasFullScan ? 'medium' : slow ? 'medium' : 'low';
    if (!firstColumnCovered(existing, columns[0] || '')) {
      const ddlColumns = [...columns, ...sortColumns
        .filter((item) => item.table === table && !columns.includes(item.column))
        .map((item) => item.column)].slice(0, 3);
      const createSql = renderCreateIndex(table, ddlColumns, dialect);
      push({
        id: '',
        kind: 'missing_index',
        severity,
        table,
        columns,
        title: `${table} 可能缺少索引`,
        reason: `过滤条件涉及 ${columns.join(', ')}，现有索引首列未覆盖。${hasFullScan ? '执行计划显示全表扫描。' : ''}`,
        ...(createSql ? { createSql } : {}),
        confidence: hasFullScan ? 0.85 : 0.65
      });
    } else if (columns.length > 1 && !prefixCovered(existing, columns)) {
      push({
        id: '',
        kind: 'composite_index',
        severity: slow ? 'medium' : 'low',
        table,
        columns,
        title: `${table} 可考虑复合索引`,
        reason: `多个条件列 ${columns.join(', ')} 未被同一索引前缀覆盖，复合索引可能减少回表。`,
        ...(renderCreateIndex(table, columns.slice(0, 3), dialect) ? { createSql: renderCreateIndex(table, columns.slice(0, 3), dialect) } : {}),
        confidence: 0.6
      });
    }
  }

  for (const item of sortColumns) {
    if (!item.table) continue;
    const existing = indexesByTable[item.table] || [];
    const sortKey = item.column;
    const filterForTable = byTable.get(item.table) || [];
    const candidate = filterForTable.includes(sortKey) ? filterForTable : [...filterForTable, sortKey];
    if (!candidate.length || prefixCovered(existing, candidate)) continue;
    if (!firstColumnCovered(existing, candidate[0] || '')) continue; // 已由 missing_index 覆盖
    push({
      id: '',
      kind: 'sort_index',
      severity: hasFilesort && slow ? 'high' : hasFilesort ? 'medium' : 'low',
      table: item.table,
      columns: candidate,
      title: `${item.table} 排序可走索引`,
      reason: `ORDER/GROUP BY 使用 ${sortKey}${hasFilesort ? '，执行计划出现外部排序' : ''}，把排序列追加到过滤列索引末尾可能有帮助。`,
      ...(renderCreateIndex(item.table, candidate.slice(0, 3), dialect) ? { createSql: renderCreateIndex(item.table, candidate.slice(0, 3), dialect) } : {}),
      confidence: hasFilesort ? 0.75 : 0.55
    });
  }

  if (hasFullScan && planRelations.length > 0 && byTable.size === 0) {
    const table = planRelations[0] || '';
    push({
      id: '',
      kind: 'full_scan',
      severity: slow ? 'medium' : 'low',
      table,
      columns: [],
      title: `${table} 出现全表扫描`,
      reason: '未从 SQL 中解析出明确的过滤列，请检查 WHERE 条件或确认表数据量；避免无过滤的 SELECT *。',
      confidence: 0.5
    });
  }

  return suggestions.sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || b.confidence - a.confidence);
}
