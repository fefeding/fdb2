/**
 * 只读 SQL 安全闸门。
 * 这里刻意不使用 query-builder 的 classifySql（它只做展示分类，不能作为安全边界）。
 */

/** 去掉注释和字符串/标识符字面量，仅保留需要检查的 SQL 结构。 */
export function stripSqlLiteralsAndComments(sql: string): string {
  const input = String(sql || '');
  let output = '';
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (ch === '-' && next === '-') {
      while (i < input.length && input[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < input.length && input[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 2;
      output += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < input.length) {
        if (input[i] === quote) {
          if (input[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        if (quote !== '`' && input[i] === '\\') {
          i += 2;
          continue;
        }
        i += 1;
      }
      output += ' ';
      continue;
    }

    output += ch;
    i += 1;
  }

  return output;
}

const FORBIDDEN_KEYWORDS = /\b(?:INSERT|UPDATE|DELETE|REPLACE|MERGE|CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE|ATTACH|DETACH|COPY|LOAD|EXECUTE|EXEC|CALL|VACUUM|REINDEX|SET|RESET|FLUSH|ANALYZE|INTO|OUTFILE|DUMPFILE|PG_SLEEP|SLEEP)\b/i;

/** 只允许单条、无副作用、无 ANALYZE 的 SELECT/WITH/SHOW/DESCRIBE/PRAGMA/EXPLAIN。 */
export function isSafeReadOnlySql(sql: string): boolean {
  const trimmed = String(sql || '').trim();
  if (!trimmed || trimmed.includes(';')) return false;

  const structure = stripSqlLiteralsAndComments(trimmed).replace(/\s+/g, ' ').trim();
  if (!/^(?:SELECT|WITH|SHOW|DESCRIBE|DESC|PRAGMA|EXPLAIN)\b/i.test(structure)) return false;
  if (FORBIDDEN_KEYWORDS.test(structure)) return false;

  return true;
}
