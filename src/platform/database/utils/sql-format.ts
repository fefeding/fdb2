/**
 * SQL 方言映射与格式化。
 * 使用 @codemirror/lang-sql 的 Lezer 解析树切分 token，只在 token 边界上重排，
 * 不会像正则替换那样破坏字符串字面量或注释里的内容。
 * 全部静态导入，兼容 VSCode webview 单文件 IIFE 构建。
 */
import {
  PostgreSQL, MySQL, MariaSQL, MSSQL, SQLite, PLSQL, StandardSQL,
  type SQLDialect
} from '@codemirror/lang-sql';

export function resolveSqlDialect(dbType: string): SQLDialect {
  const type = (dbType || '').toLowerCase();
  if (type.includes('mariadb')) return MariaSQL;
  if (type.includes('mysql')) return MySQL;
  if (type.includes('postgres') || type.includes('cockroach') || type.includes('crdb')) return PostgreSQL;
  if (type.includes('sqlite')) return SQLite;
  if (type.includes('mssql') || type.includes('sqlserver')) return MSSQL;
  if (type.includes('oracle')) return PLSQL;
  return StandardSQL;
}

const CLAUSES = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET',
  'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'FULL JOIN', 'CROSS JOIN', 'JOIN', 'ON',
  'UNION ALL', 'UNION', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM',
  'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'WITH', 'RETURNING'
]);

// 不包含 COUNT/SUM/DEFAULT 等常见列名，避免把标识符强制大写
const KEYWORDS = new Set([
  ...CLAUSES,
  'AND', 'OR', 'AS', 'IN', 'NOT', 'NULL', 'IS', 'LIKE', 'BETWEEN', 'DISTINCT',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'EXISTS', 'ASC', 'DESC', 'BY', 'TRUE', 'FALSE'
]);

const CLAUSE_PHRASES = Array.from(CLAUSES)
  .map(clause => clause.split(' '))
  .filter(words => words.length > 1)
  .sort((a, b) => b.length - a.length);

const SPACE_BEFORE_PAREN = new Set(['IN', 'EXISTS', 'VALUES', 'ON', 'AND', 'OR', 'NOT']);

interface Token {
  text: string;
  name: string;
  upper: string;
}

/** 基于解析树的 token 边界格式化 SQL；关键字大小写规范化，字符串/注释原样保留。 */
export function formatSqlByParser(sql: string, dbType: string): string {
  const source = (sql || '').trim();
  if (!source) return '';

  const tree = resolveSqlDialect(dbType).language.parser.parse(source);
  const tokens: Token[] = [];
  const walk = (node: any) => {
    if (!node.firstChild) {
      const text = source.slice(node.from, node.to);
      tokens.push({ text, name: node.name, upper: text.toUpperCase() });
    }
    for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
  };
  walk(tree.topNode);
  if (!tokens.length) return source;

  const out: string[] = [];
  let line = '';
  let indent = 0;

  const flush = () => {
    if (line.trim()) out.push(line.trimEnd());
    line = '';
  };
  const pad = () => { line = ' '.repeat(indent); };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    let upper = token.upper;
    // 按最长匹配合并 CREATE TABLE / DELETE FROM / GROUP BY 等多词子句
    const phrase = CLAUSE_PHRASES.find(words => words.every((word, offset) => tokens[i + offset]?.upper === word));
    if (phrase) {
      i += phrase.length - 1;
      upper = phrase.join(' ');
    }

    if (token.name === 'LineComment' || token.name === 'BlockComment') {
      flush();
      out.push(token.text);
      pad();
      continue;
    }

    if (CLAUSES.has(upper)) {
      flush();
      indent = 0;
      pad();
      line += upper;
      continue;
    }

    if (upper === 'AND' || upper === 'OR') {
      flush();
      indent = 2;
      pad();
      line += upper;
      continue;
    }

    if (upper === ',') {
      line += ',';
      flush();
      indent = 4;
      pad();
      continue;
    }

    if (upper === ';') {
      line += ';';
      flush();
      indent = 0;
      pad();
      continue;
    }

    const text = KEYWORDS.has(upper) && token.name === 'Keyword' ? upper : token.text;
    if (!line.trim()) {
      pad();
      line += text;
      continue;
    }
    const noSpaceBefore = [',', ')', ';', '.'].includes(upper);
    const noSpaceAfterParen = line.trimEnd().endsWith('(');
    const noSpaceBeforeParen = upper === '(' && !SPACE_BEFORE_PAREN.has(
      line.trimEnd().split(/\s+/).pop()?.toUpperCase() || ''
    );
    line += (noSpaceBefore || noSpaceAfterParen || noSpaceBeforeParen ? '' : ' ') + text;
  }
  flush();
  return out.filter((part, index) => part !== '' || index === out.length - 1).join('\n').trim();
}
