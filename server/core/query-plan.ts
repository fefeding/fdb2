/**
 * 执行计划归一化：把各数据库方言原生的 EXPLAIN 结果转换成统一的树结构。
 * 纯函数，不访问数据库，便于单测与前后端复用。
 */

export type PlanIssueKind =
  | 'full_scan'
  | 'filesort'
  | 'temp_table'
  | 'join_buffer'
  | 'high_cost'
  | 'stale_stats';

export interface PlanIssue {
  kind: PlanIssueKind;
  severity: 'high' | 'medium' | 'low';
  message: string;
  nodeId: string;
}

export interface PlanNode {
  id: string;
  label: string;
  operation: string;
  relation?: string;
  indexName?: string;
  detail?: string;
  estimatedRows?: number | null;
  cost?: number | null;
  actualRows?: number | null;
  children: PlanNode[];
  issues: PlanIssue[];
}

export interface NormalizedPlan {
  dialect: string;
  root: PlanNode | null;
  nodeCount: number;
  issues: PlanIssue[];
  /** 原始结果行数，前端在无法归一化时可回退展示原始数据 */
  rawRows: number;
}

function firstValue(source: any, keys: string[]): any {
  if (!source || typeof source !== 'object') return undefined;
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function finiteNumber(value: any): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** PG 的 FORMAT JSON 可能被驱动解析成字符串、单层或双层数组，这里统一摊平成行。 */
export function toPlanRows(plan: any): any[] {
  let value = plan;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [{ explain: value }];
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, 'QUERY PLAN')) {
    value = value['QUERY PLAN'];
  }
  if (Array.isArray(value)) {
    if (value.length === 1 && value[0] && typeof value[0] === 'object' && Object.prototype.hasOwnProperty.call(value[0], 'QUERY PLAN')) {
      return toPlanRows(value[0]['QUERY PLAN']);
    }
    return value;
  }
  if (value && typeof value === 'object') return [value];
  return [];
}

/**
 * 把 EXPLAIN 输出归一化成树。
 * 未知方言或无法识别的结构返回 root:null，调用方仍可展示原始 plan。
 */
export function normalizePlan(dialect: string, plan: any): NormalizedPlan {
  let sequence = 0;
  const nextId = () => `n${(sequence += 1)}`;
  const issues: PlanIssue[] = [];
  const addIssue = (node: PlanNode, kind: PlanIssueKind, severity: PlanIssue['severity'], message: string) => {
    const issue = { kind, severity, message, nodeId: node.id };
    node.issues.push(issue);
    issues.push(issue);
  };

  const rows = toPlanRows(plan);

  const pgNode = (raw: any): PlanNode => {
    const operation = String(firstValue(raw, ['Node Type', 'nodeType']) || 'Plan');
    const relation = firstValue(raw, ['Relation Name', 'relationName']);
    const alias = firstValue(raw, ['Alias', 'alias']);
    const indexName = firstValue(raw, ['Index Name', 'indexName']);
    const parts: string[] = [];
    if (raw?.Filter) parts.push(`Filter: ${raw.Filter}`);
    if (raw?.['Index Cond']) parts.push(`Index Cond: ${raw['Index Cond']}`);
    if (raw?.['Recheck Cond']) parts.push(`Recheck Cond: ${raw['Recheck Cond']}`);
    if (raw?.['Sort Key']) parts.push(`Sort Key: ${Array.isArray(raw['Sort Key']) ? raw['Sort Key'].join(', ') : raw['Sort Key']}`);
    if (raw?.['Join Type']) parts.push(`Join: ${raw['Join Type']}`);

    const node: PlanNode = {
      id: nextId(),
      label: `${operation}${relation ? ` on ${relation}` : ''}${indexName ? ` using ${indexName}` : ''}`,
      operation,
      ...(relation ? { relation: String(relation) } : {}),
      ...(alias ? { alias: String(alias) } : {}),
      ...(indexName ? { indexName: String(indexName) } : {}),
      ...(parts.length ? { detail: parts.join('; ') } : {}),
      estimatedRows: finiteNumber(firstValue(raw, ['Plan Rows', 'planRows'])),
      cost: finiteNumber(firstValue(raw, ['Total Cost', 'totalCost'])),
      actualRows: finiteNumber(firstValue(raw, ['Actual Rows', 'actualRows'])),
      children: Array.isArray(raw?.Plans) ? raw.Plans.map(pgNode) : [],
      issues: []
    };

    if (/Seq Scan/i.test(operation)) {
      addIssue(node, 'full_scan', 'medium', '顺序扫描整张表，过滤条件可能缺少可用索引');
    }
    if (/Sort/i.test(operation) && /external|temporary|disk/i.test(String(raw?.['Sort Method'] || ''))) {
      addIssue(node, 'filesort', 'high', '排序落到磁盘（external sort），考虑让索引覆盖排序键');
    }
    const estimated = node.estimatedRows;
    const actual = node.actualRows;
    if (typeof estimated === 'number' && typeof actual === 'number' && estimated > 0 && actual > estimated * 10) {
      addIssue(node, 'stale_stats', 'medium', `实际行数 ${actual} 远超估算 ${estimated}，统计信息可能过期`);
    }
    return node;
  };

  const mysqlNode = (row: any): PlanNode => {
    const table = String(firstValue(row, ['table', 'TABLE']) || '');
    const accessType = String(firstValue(row, ['type', 'Type', 'select_type']) || '');
    const key = firstValue(row, ['key', 'Key']);
    const possibleKeys = firstValue(row, ['possible_keys', 'possibleKeys']);
    const extra = String(firstValue(row, ['Extra', 'extra']) || '');
    const parts: string[] = [];
    if (possibleKeys) parts.push(`possible_keys: ${possibleKeys}`);
    if (key) parts.push(`key: ${key}`);
    if (row?.ref) parts.push(`ref: ${row.ref}`);
    if (extra) parts.push(extra);

    const node: PlanNode = {
      id: nextId(),
      label: table ? `${accessType || 'QUERY'} on ${table}` : accessType || 'QUERY',
      operation: accessType,
      ...(table && !table.startsWith('<') ? { relation: table } : {}),
      ...(key ? { indexName: String(key) } : {}),
      ...(parts.length ? { detail: parts.join('; ') } : {}),
      estimatedRows: finiteNumber(firstValue(row, ['rows', 'Rows'])),
      cost: finiteNumber(row?.filtered),
      children: [],
      issues: []
    };

    if (String(accessType).toUpperCase() === 'ALL') {
      addIssue(node, 'full_scan', 'medium', '全表扫描（type=ALL），考虑为过滤列建立索引');
    }
    if (/using filesort/i.test(extra)) {
      addIssue(node, 'filesort', 'high', 'Using filesort，排序无法利用索引');
    }
    if (/using temporary/i.test(extra)) {
      addIssue(node, 'temp_table', 'high', 'Using temporary，分组/去重使用了临时表');
    }
    if (/using join buffer/i.test(extra)) {
      addIssue(node, 'join_buffer', 'medium', 'Using join buffer，关联缺少合适索引');
    }
    const estimated = node.estimatedRows;
    if (typeof estimated === 'number' && estimated >= 100000) {
      addIssue(node, 'high_cost', 'medium', `扫描行数估算 ${estimated}，代价较高`);
    }
    return node;
  };

  const sqliteNode = (row: any): PlanNode => {
    const detail = String(firstValue(row, ['detail', 'Detail']) || '');
    const operation = detail.split(/\s+/)[0] || 'QUERY';
    const relationMatch = detail.match(/\b(?:SCAN|SEARCH)\s+(?:CONSTANT\s+)?([^\s]+)/i);
    const indexMatch = detail.match(/USING (?:COVERING )?INDEX\s+([^\s(]+)/i);
    const node: PlanNode = {
      id: nextId(),
      label: detail || operation,
      operation,
      ...(relationMatch ? { relation: relationMatch[1] } : {}),
      ...(indexMatch ? { indexName: indexMatch[1] } : {}),
      ...(detail ? { detail } : {}),
      children: [],
      issues: []
    };
    if (/^SCAN\b/i.test(detail) && !indexMatch) {
      addIssue(node, 'full_scan', 'medium', 'SQLite 顺序扫描，考虑为过滤列建立索引');
    }
    if (/USE TEMP B-TREE FOR ORDER BY/i.test(detail)) {
      addIssue(node, 'filesort', 'medium', '排序使用临时 B-Tree，可考虑索引覆盖排序键');
    }
    return node;
  };

  const clickhouseNode = (line: string): PlanNode => {
    const detail = line.trim();
    const node: PlanNode = {
      id: nextId(),
      label: detail || 'QUERY',
      operation: detail.split(/\s+/)[0] || 'QUERY',
      ...(detail ? { detail } : {}),
      children: [],
      issues: []
    };
    if (/full scan/i.test(detail)) {
      addIssue(node, 'full_scan', 'medium', 'ClickHouse 全表扫描，考虑使用分区键/跳跃索引');
    }
    return node;
  };

  let root: PlanNode | null = null;

  if (dialect === 'postgres' || dialect === 'cockroachdb') {
    const raw = rows.find((row) => row && (row.Plan || row.plan)) || rows[0];
    const planRoot = raw?.Plan || raw?.plan;
    if (planRoot) root = pgNode(planRoot);
  } else if (dialect === 'mysql') {
    const entries = rows.map((row, index) => ({
      row,
      id: Number.isFinite(Number(row?.id)) ? Number(row.id) : 100000 + index,
      index
    }));
    entries.sort((a, b) => a.id - b.id || a.index - b.index);
    const byId = new Map<number, PlanNode>();
    const roots: PlanNode[] = [];
    for (const entry of entries) {
      const node = mysqlNode(entry.row);
      if (byId.has(entry.id)) {
        byId.get(entry.id)!.children.push(node);
        continue;
      }
      let parent: PlanNode | undefined;
      for (let candidate = entry.id - 1; candidate >= 0; candidate -= 1) {
        if (byId.has(candidate)) {
          parent = byId.get(candidate);
          break;
        }
      }
      if (parent) parent.children.push(node);
      else roots.push(node);
      byId.set(entry.id, node);
    }
    root = roots.length > 1 ? { id: nextId(), label: 'Query', operation: 'QUERY', children: roots, issues: [] } : roots[0] || null;
  } else if (dialect === 'sqlite') {
    const nodes = rows.map(sqliteNode);
    const idMap = new Map<number, PlanNode>();
    rows.forEach((row, index) => {
      const id = Number(row?.id);
      const current = nodes[index];
      if (current && Number.isFinite(id)) idMap.set(id, current);
    });
    const roots: PlanNode[] = [];
    rows.forEach((row, index) => {
      const current = nodes[index];
      if (!current) return;
      const parentId = Number(row?.parent);
      const parent = idMap.get(parentId);
      if (parent && parent !== current) parent.children.push(current);
      else roots.push(current);
    });
    root = roots.length > 1 ? { id: nextId(), label: 'Query', operation: 'QUERY', children: roots, issues: [] } : roots[0] || null;
  } else if (dialect === 'clickhouse') {
    const lines = rows.map((row) => String(firstValue(row, ['explain', 'EXPLAIN', 'statement']) ?? row ?? ''));
    const roots: PlanNode[] = [];
    const stack: Array<{ indent: number; node: PlanNode }> = [];
    for (const line of lines) {
      const indent = line.length - line.trimStart().length;
      const node = clickhouseNode(line);
      let parent = stack[stack.length - 1];
      while (parent && parent.indent >= indent) {
        stack.pop();
        parent = stack[stack.length - 1];
      }
      if (parent) parent.node.children.push(node);
      else roots.push(node);
      stack.push({ indent, node });
    }
    root = roots.length > 1 ? { id: nextId(), label: 'Query', operation: 'QUERY', children: roots, issues: [] } : roots[0] || null;
  }

  return {
    dialect,
    root,
    nodeCount: sequence,
    issues,
    rawRows: rows.length
  };
}
