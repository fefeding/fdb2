import { execFileSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { ServerLocale, tr } from './i18n';

/**
 * 外部数据库命令行工具（mysqldump / mysql / pg_dump / psql / rman）的统一执行封装。
 *
 * Windows 下 cmd.exe 按系统 ANSI 代码页输出错误信息（简体中文为 936/GBK），
 * 而 Node 的 execSync 默认按 UTF-8 解码 stderr，导致中文报错变成乱码。
 * 这里以 Buffer 读取输出并按控制台代码页解码，同时隐藏命令中的密码。
 */

const CODEPAGE_TO_ENCODING: Record<number, string> = {
  437: 'windows-1252',
  850: 'windows-1252',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  65001: 'utf-8'
};

let cachedEncoding: string | undefined;

function tryTextDecoder(encoding: string): string | undefined {
  try {
    new TextDecoder(encoding);
    return encoding;
  } catch {
    return undefined;
  }
}

function getWindowsConsoleEncoding(): string {
  if (cachedEncoding) return cachedEncoding;
  if (process.platform !== 'win32') return (cachedEncoding = 'utf-8');

  // chcp 的数字输出为 ASCII，即使提示文本本身是本地化语言也能解析
  try {
    if (typeof execFileSync === 'function') {
      const output = execFileSync('cmd.exe', ['/d', '/s', '/c', 'chcp'], {
        encoding: 'buffer',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000
      });
      const codepage = Number(String(output).match(/(\d{3,5})/)?.[1]);
      const label = CODEPAGE_TO_ENCODING[codepage];
      if (label) {
        const supported = tryTextDecoder(label) || (codepage === 936 ? undefined : tryTextDecoder('utf-8'));
        if (supported) return (cachedEncoding = supported);
      }
    }
  } catch {
    // chcp 不可用时退回系统区域设置对应的常见编码
  }

  return (cachedEncoding = tryTextDecoder('gbk') || 'utf-8');
}

function decodeIconvFallback(buffer: Buffer, encoding: string): string | undefined {
  try {
    // 可选依赖：若运行环境中的 Node 未编译 full-icu，可借助已安装的 iconv-lite 解码
    const iconv = require('iconv-lite');
    return iconv.decode(buffer, encoding === 'gbk' ? 'gbk' : encoding);
  } catch {
    return undefined;
  }
}

function decodeStrict(buffer: Buffer, encoding: string): string | undefined {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
    if (!text.includes('\uFFFD')) return text;
  } catch {
    // 编码不受支持，或字节序列不符合该编码
  }
  const fallback = decodeIconvFallback(buffer, encoding);
  return fallback && !fallback.includes('\uFFFD') ? fallback : undefined;
}

// 在非 Windows 环境也可能收到 Windows cmd.exe 按本地 ANSI 代码页输出的报错（常见为简体中文 GBK）
const ANSI_FALLBACK_ENCODINGS = ['gbk', 'big5', 'shift_jis', 'euc-kr', 'windows-1252'];

export function decodeConsoleOutput(data: Buffer | string | null | undefined, encoding?: string): string {
  if (data === null || data === undefined) return '';
  if (!Buffer.isBuffer(data)) return String(data);
  if (data.length === 0) return '';

  const label = encoding || getWindowsConsoleEncoding();
  const direct = decodeStrict(data, label);
  if (direct !== undefined) return direct;

  if (!encoding) {
    for (const candidate of ANSI_FALLBACK_ENCODINGS) {
      if (candidate === label) continue;
      const decoded = decodeStrict(data, candidate);
      if (decoded !== undefined) return decoded;
    }
  }

  try {
    return new TextDecoder(label).decode(data);
  } catch {
    return decodeIconvFallback(data, label) || data.toString('utf8');
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 隐藏命令行中的密码，避免凭据出现在弹窗和日志里 */
export function maskCommandSecrets(command: string, secrets: Array<string | undefined> = []): string {
  let masked = command;
  for (const secret of secrets) {
    if (!secret) continue;
    const escaped = escapeRegExp(secret);
    masked = masked
      .replace(new RegExp(`(-p|--password[= ]|password=)${escaped}`, 'gi'), '$1***')
      .replace(new RegExp(`(/)${escaped}(@)`, 'g'), '$1***$2');
  }
  return masked;
}

function safeReaddir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

let cachedCandidateDirs: string[] | undefined;

/** Windows 下 MySQL / PostgreSQL 等客户端的常见安装目录 */
function getWindowsCandidateDirs(): string[] {
  if (cachedCandidateDirs) return cachedCandidateDirs;
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    'C:\\Program Files\\MySQL',
    'C:\\Program Files (x86)\\MySQL',
    'C:\\Program Files\\PostgreSQL',
    'C:\\Program Files\\MariaDB',
    'C:\\xampp',
    'C:\\wamp64\\bin\\mysql',
    'C:\\wamp\\bin\\mysql',
    'C:\\laragon\\bin\\mysql',
    'C:\\phpstudy_pro\\Extensions',
    'C:\\phpstudy',
    'C:\\mysql',
    'C:\\tools\\mysql',
    'C:\\ProgramData\\chocolatey\\bin',
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'scoop', 'shims') : undefined
  ].filter((root): root is string => !!root);

  const dirs = new Set<string>();
  for (const root of roots) {
    dirs.add(path.join(root, 'bin'));
    for (const entry of safeReaddir(root)) {
      const child = path.join(root, entry);
      if (!isDirectory(child)) continue;
      dirs.add(path.join(child, 'bin'));
      for (const sub of safeReaddir(child)) {
        const grand = path.join(child, sub);
        if (isDirectory(grand)) dirs.add(path.join(grand, 'bin'));
      }
    }
  }
  return (cachedCandidateDirs = Array.from(dirs));
}

const resolvedCliCache = new Map<string, string>();

/**
 * 解析命令行工具路径：Windows 下优先从常见安装目录查找，
 * 找到则返回带引号的绝对路径，避免 VS Code 扩展进程 PATH 缺少客户端 bin 目录。
 */
export function resolveCliCommand(executable: string): string {
  if (process.platform !== 'win32' || path.isAbsolute(executable)) return executable;
  if (resolvedCliCache.has(executable)) return resolvedCliCache.get(executable)!;

  const exeName = executable.toLowerCase().endsWith('.exe') ? executable : `${executable}.exe`;
  let resolved = executable;
  for (const dir of getWindowsCandidateDirs()) {
    const candidate = path.join(dir, exeName);
    if (fs.existsSync(candidate)) {
      resolved = `"${candidate}"`;
      break;
    }
  }
  resolvedCliCache.set(executable, resolved);
  return resolved;
}

function buildNotFoundHint(cli: string, locale?: ServerLocale): string {
  const tipsZh: Record<string, string> = {
    mysqldump: '请安装 MySQL 客户端工具，并将 mysqldump.exe 所在目录（通常为 C:\\Program Files\\MySQL\\MySQL Server X.Y\\bin）加入系统 PATH',
    mysql: '请安装 MySQL 客户端工具，并将 mysql.exe 所在目录（通常为 C:\\Program Files\\MySQL\\MySQL Server X.Y\\bin）加入系统 PATH',
    pg_dump: '请安装 PostgreSQL 客户端工具，并将 pg_dump.exe 所在目录（通常为 C:\\Program Files\\PostgreSQL\\<版本>\\bin）加入系统 PATH',
    psql: '请安装 PostgreSQL 客户端工具，并将 psql.exe 所在目录（通常为 C:\\Program Files\\PostgreSQL\\<版本>\\bin）加入系统 PATH',
    rman: '请安装 Oracle 客户端工具，并将 rman.exe 所在目录加入系统 PATH'
  };
  const tipsEn: Record<string, string> = {
    mysqldump: 'install the MySQL client tools and add the directory containing mysqldump.exe (usually C:\\Program Files\\MySQL\\MySQL Server X.Y\\bin) to PATH',
    mysql: 'install the MySQL client tools and add the directory containing mysql.exe (usually C:\\Program Files\\MySQL\\MySQL Server X.Y\\bin) to PATH',
    pg_dump: 'install the PostgreSQL client tools and add the directory containing pg_dump.exe (usually C:\\Program Files\\PostgreSQL\\<version>\\bin) to PATH',
    psql: 'install the PostgreSQL client tools and add the directory containing psql.exe (usually C:\\Program Files\\PostgreSQL\\<version>\\bin) to PATH',
    rman: 'install the Oracle client tools and add the directory containing rman.exe to PATH'
  };
  const fallback = tr(locale, '请安装对应的数据库客户端工具并将其加入系统 PATH', 'install the corresponding database client tools and add them to PATH');
  return tr(
    locale,
    `未找到命令 ${cli}，${tipsZh[cli] || fallback}。`,
    `Command not found: ${cli}. Please ${tipsEn[cli] || fallback}.`
  );
}

export interface ShellCommandOptions {
  env?: NodeJS.ProcessEnv;
  secrets?: Array<string | undefined>;
  cli?: string;
  locale?: ServerLocale;
}

function formatShellError(error: any, command: string, options: ShellCommandOptions): Error {
  const prefix = tr(options.locale, '原始错误：', 'Original error: ');
  const hasOutputBuffers = Buffer.isBuffer(error?.stderr) || Buffer.isBuffer(error?.stdout);
  if (!hasOutputBuffers) {
    // 兼容未返回 Buffer 的错误（如测试桩或 spawn 失败）
    const raw = error?.message || String(error);
    const cli = options.cli;
    if (cli && (error?.code === 'ENOENT' || isCommandNotFound(raw, cli))) {
      const hint = buildNotFoundHint(cli, options.locale);
      return new Error(`${hint}\n${prefix}${raw}`);
    }
    return new Error(maskCommandSecrets(raw, options.secrets));
  }

  const detail = [decodeConsoleOutput(error?.stderr), decodeConsoleOutput(error?.stdout)]
    .filter(Boolean)
    .join('\n')
    .trim();

  const cli = options.cli;
  if (cli && (error?.code === 'ENOENT' || error?.status === 127 || isCommandNotFound(detail, cli))) {
    return new Error(`${buildNotFoundHint(cli, options.locale)}${detail ? `\n${prefix}${detail}` : ''}`);
  }

  const safeCommand = maskCommandSecrets(command, options.secrets);
  return new Error(detail ? `Command failed: ${safeCommand}\n${detail}` : `Command failed: ${safeCommand}`);
}

function isCommandNotFound(detail: string, cli: string): boolean {
  return /不是内部或外部命令|is not recognized as an internal or external command|command not found|no such file or directory/i.test(
    detail
  ) && detail.toLowerCase().includes(cli.toLowerCase());
}

/** 判断失败是否由命令行工具缺失导致（用于自动降级到纯 Node 实现） */
export function isCliNotFoundError(error: any, cli?: string): boolean {
  const message = String(error?.message || '');
  if (cli) {
    if (message.includes(`未找到命令 ${cli}`)) return true;
    return isCommandNotFound(message, cli);
  }
  return /未找到命令|不是内部或外部命令|is not recognized as an internal or external command|command not found/i.test(message);
}

/** 执行备份/恢复等外部命令，返回按控制台编码解码后的标准输出 */
export function runShellCommand(command: string, options: ShellCommandOptions = {}): string {
  const execOptions: Record<string, any> = {
    encoding: 'buffer',
    stdio: ['ignore', 'pipe', 'pipe']
  };
  if (options.env) execOptions.env = options.env;

  try {
    return decodeConsoleOutput(execSync(command, execOptions));
  } catch (error) {
    throw formatShellError(error, command, options);
  }
}
