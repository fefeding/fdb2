/**
 * 跨库结构 diff 的纯计算层。
 * 源库结构作为"原始态"、目标库结构作为"目标态"，DDL 一律按目标库方言生成。
 * 跨库改名猜测风险高（会毁数据），因此只展示疑似改名、不生成改名语句。
 */
import type { DialectKind } from '../dialect';
import type { CanonicalTable, TableChangeSet } from '../../model/ddl-spec';
import { canonicalizeTableEntity } from './canonical';
import { diffTable } from './diff';
import { ddlCapabilities, emitAlterDdl, emitCreateDdl } from './ddl-emitter';
import type { AlterDdlOptions, EmitCreateOptions } from './ddl-emitter';

export interface CrossDbTableInput {
  name: string;
  comment?: string;
  columns: any[];
}

export interface CrossDbComparison {
  tableName: string;
  sourceName: string | null;
  targetName: string | null;
  status: 'matched' | 'source_only' | 'target_only';
  changeSet: TableChangeSet | null;
  statements: string[];
  error?: string;
  sourceCanonical: CanonicalTable | null;
  targetCanonical: CanonicalTable | null;
}

export interface CrossDbCompareOptions {
  alterOptions?: AlterDdlOptions;
  createOptions?: EmitCreateOptions;
}

/** 跨方言不能沿用 tableNameEquals（大小写语义相反），统一按小写名配对。 */
export function matchCrossDbTables(
  source: CrossDbTableInput[],
  target: CrossDbTableInput[]
): Array<{ source: CrossDbTableInput | null; target: CrossDbTableInput | null }> {
  const targetByLower = new Map<string, CrossDbTableInput>();
  for (const table of target || []) targetByLower.set(String(table.name || '').toLowerCase(), table);
  const matchedTargets = new Set<string>();
  const pairs: Array<{ source: CrossDbTableInput | null; target: CrossDbTableInput | null }> = [];

  for (const table of source || []) {
    const key = String(table.name || '').toLowerCase();
    const targetTable = targetByLower.get(key) || null;
    if (targetTable) matchedTargets.add(key);
    pairs.push({ source: table, target: targetTable });
  }
  for (const table of target || []) {
    const key = String(table.name || '').toLowerCase();
    if (!matchedTargets.has(key)) pairs.push({ source: null, target: table });
  }
  return pairs;
}

export function compareCrossDbTable(
  source: CrossDbTableInput | null,
  target: CrossDbTableInput | null,
  targetKind: DialectKind,
  options: CrossDbCompareOptions = {}
): CrossDbComparison {
  const name = String(target?.name || source?.name || '');
  const sourceCanonical = source ? canonicalizeTableEntity(source) : null;
  const targetCanonical = target ? canonicalizeTableEntity(target) : null;
  // 配对已按小写表名完成；两侧大小写/表示差异不是重命名，绝不能生成 RENAME TABLE。
  if (sourceCanonical && targetCanonical) sourceCanonical.name = targetCanonical.name;
  const caps = ddlCapabilities(targetKind);

  if (sourceCanonical && !targetCanonical) {
    if (!caps.createTable) {
      return {
        tableName: name, sourceName: source!.name, targetName: null, status: 'source_only',
        changeSet: null, statements: [], error: `目标方言（${targetKind}）不支持自动建表`,
        sourceCanonical, targetCanonical
      };
    }
    return {
      tableName: name, sourceName: source!.name, targetName: null, status: 'source_only',
      changeSet: null,
      statements: emitCreateDdl(targetKind, sourceCanonical, options.createOptions),
      sourceCanonical, targetCanonical
    };
  }

  if (!sourceCanonical && targetCanonical) {
    // 目标独有的表绝不生成 DROP：迁移向导只做"补齐/对齐"，删除是显式破坏性操作。
    return {
      tableName: name, sourceName: null, targetName: target!.name, status: 'target_only',
      changeSet: null, statements: [], sourceCanonical, targetCanonical
    };
  }

  if (!sourceCanonical || !targetCanonical) {
    return {
      tableName: name, sourceName: null, targetName: null, status: 'matched',
      changeSet: null, statements: [], error: '两侧均未找到表结构',
      sourceCanonical, targetCanonical
    };
  }

  const changeSet = diffTable(sourceCanonical, targetCanonical);
  if (changeSet.renamed.length) {
    const pairs = changeSet.renamed.map((item) => `${item.from}→${item.to}`).join(', ');
    return {
      tableName: name, sourceName: source!.name, targetName: target!.name, status: 'matched',
      changeSet, statements: [],
      error: `检测到疑似列改名（${pairs}），跨库迁移不自动执行改名，请人工确认`,
      sourceCanonical, targetCanonical
    };
  }

  let error = '';
  if (!caps.alterTable) error = `目标方言（${targetKind}）不支持在线修改表结构`;
  if (changeSet.primaryKey && !caps.alterPrimaryKey) error = `目标方言（${targetKind}）不支持修改主键`;
  if (!error && changeSet.primaryKey && (targetKind === 'mssql' || targetKind === 'sap')) {
    error = `目标方言（${targetKind}）修改主键依赖真实约束名，跨库迁移请人工确认`;
  }
  const statements = error ? [] : emitAlterDdl(targetKind, sourceCanonical, targetCanonical, options.alterOptions);
  return {
    tableName: name, sourceName: source!.name, targetName: target!.name, status: 'matched',
    changeSet, statements, ...(error ? { error } : {}), sourceCanonical, targetCanonical
  };
}

export interface CrossDbDiffSummary {
  total: number;
  matched: number;
  sourceOnly: number;
  targetOnly: number;
  changed: number;
  identical: number;
  errors: number;
}

export function summarizeCrossDbDiff(comparisons: CrossDbComparison[]): CrossDbDiffSummary {
  const summary: CrossDbDiffSummary = {
    total: comparisons.length, matched: 0, sourceOnly: 0, targetOnly: 0,
    changed: 0, identical: 0, errors: 0
  };
  for (const item of comparisons) {
    if (item.error) summary.errors += 1;
    if (item.status === 'source_only') summary.sourceOnly += 1;
    else if (item.status === 'target_only') summary.targetOnly += 1;
    else {
      summary.matched += 1;
      if (item.statements.length > 0) summary.changed += 1;
      else summary.identical += 1;
    }
  }
  return summary;
}
