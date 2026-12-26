/**
 * 查询结果交付：CSV / Markdown / JSON / SQL INSERT 格式化，
 * 支持保存到文件、插入当前编辑器，让 AI/SQL 分析结论能直接落到代码库或文档。
 */
import * as vscode from 'vscode';
import type { SqlFileRunner, SqlRunRecord } from './SqlFileRunner';

export type ResultFormat = 'csv' | 'markdown' | 'json' | 'sql';

function cellText(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function normalizeRows(rows: any[]): { columns: string[]; values: any[][] } {
  const objects = (Array.isArray(rows) ? rows : []).map((r) =>
    r && typeof r === 'object' && !Array.isArray(r) ? r : { result: r }
  );
  const columns = Array.from(new Set(objects.flatMap((r) => Object.keys(r))));
  return { columns, values: objects.map((r) => columns.map((c) => r[c])) };
}

export function formatRowsAs(
  rows: any[],
  format: ResultFormat,
  options: { table?: string } = {}
): string {
  const { columns, values } = normalizeRows(rows);
  switch (format) {
    case 'json':
      return JSON.stringify(rows ?? [], null, 2) + '\n';
    case 'csv':
      return [
        columns.map(csvCell).join(','),
        ...values.map((row) => row.map(csvCell).join(',')),
      ].join('\n') + '\n';
    case 'markdown':
      return [
        '| ' + columns.map((c) => c.replace(/\|/g, '\\|')).join(' | ') + ' |',
        '| ' + columns.map(() => '---').join(' | ') + ' |',
        ...values.map((row) => '| ' + row.map((v) => cellText(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ') + ' |'),
      ].join('\n') + '\n';
    case 'sql': {
      const table = options.table || 'result';
      const quoted = '`' + table.replace(/`/g, '``') + '`';
      if (!columns.length) return `-- 无结果行\n`;
      const cols = columns.map((c) => '`' + c.replace(/`/g, '``') + '`').join(', ');
      return values
        .map((row) => `INSERT INTO ${quoted} (${cols}) VALUES (${row.map(sqlValue).join(', ')});`)
        .join('\n') + '\n';
    }
  }
}

function csvCell(v: any): string {
  const s = cellText(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function sqlValue(v: any): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return "'" + cellText(v).replace(/'/g, "''") + "'";
}

const EXT: Record<ResultFormat, string> = {
  csv: 'csv',
  markdown: 'md',
  json: 'json',
  sql: 'sql',
};

async function pickFormat(): Promise<ResultFormat | undefined> {
  const pick = await vscode.window.showQuickPick(
    [
      { label: 'CSV', value: 'csv', description: 'Excel / 数据分析工具通用' },
      { label: 'Markdown 表格', value: 'markdown', description: '适合文档与 AI 对话' },
      { label: 'JSON', value: 'json', description: '保留嵌套字段' },
      { label: 'SQL INSERT', value: 'sql', description: '生成可回放的插入语句' },
    ],
    { placeHolder: '选择导出格式' }
  );
  return pick?.value as ResultFormat | undefined;
}

async function promptTable(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    prompt: 'INSERT 语句的目标表名',
    value: 'result',
    validateInput: (v) => (/^[A-Za-z_][\w$.]*$/.test(v.trim()) ? undefined : '表名仅允许字母、数字、下划线、点与 $'),
  });
}

export async function exportLastResult(runner: SqlFileRunner, format?: ResultFormat): Promise<void> {
  const record: SqlRunRecord | undefined = runner.getLastResult();
  if (!record) {
    vscode.window.showWarningMessage('没有可导出的最近查询结果。请先在 .sql 文件中执行一次查询。');
    return;
  }
  if (!record.rows.length) {
    vscode.window.showInformationMessage('最近一次查询没有返回数据行。');
    return;
  }
  const fmt = format || (await pickFormat());
  if (!fmt) return;
  const table = fmt === 'sql' ? await promptTable() : undefined;
  if (fmt === 'sql' && !table) return;
  const content = formatRowsAs(record.rows, fmt, { table });
  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.workspace.workspaceFolders?.[0]
      ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, `fdb2-result-${Date.now()}.${EXT[fmt]}`)
      : undefined,
    filters: { [fmt.toUpperCase()]: [EXT[fmt]] },
  });
  if (!uri) return;
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
  const pick = await vscode.window.showInformationMessage(`结果已导出到 ${uri.fsPath}`, '打开文件');
  if (pick === '打开文件') await vscode.window.showTextDocument(uri);
}

export async function insertResultIntoEditor(
  runner: SqlFileRunner,
  format: ResultFormat = 'markdown'
): Promise<void> {
  const record = runner.getLastResult();
  if (!record || !record.rows.length) {
    vscode.window.showWarningMessage('没有可插入的最近查询结果。');
    return;
  }
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('请先打开一个编辑器。');
    return;
  }
  const text = formatRowsAs(record.rows, format, { table: 'result' });
  await editor.edit((builder) => builder.insert(editor.selection.active, `\n${text}`));
  vscode.window.showInformationMessage(`已插入 ${record.rows.length} 行 ${format} 结果。`);
}
