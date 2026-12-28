import * as http from "node:http";
import * as https from "node:https";
import * as fs from "node:fs";
import * as path from "node:path";
import { ConnectionService } from './service/connection.service';
import { DatabaseService } from './service/database/database.service';
import {
  startExportJob,
  finishExportJob,
  getExportProgress,
  reportExportRows,
  linkExportJob,
  getExportJobRoute
} from './service/database/export-progress';
import { dataModelOf, getDialectInfo } from './core/dialect';
import { canonicalizeTableEntity } from './core/schema/canonical';
import { diffTable } from './core/schema/diff';
import { emitAlterDdl, emitCreateDdl } from './core/schema/ddl-emitter';
import { getDataDir, getDataPath, ensureDataDir } from './utils/data-dir';
import { resolveLocale, tr } from './utils/i18n';
import { ClickHouseService } from './service/database/clickhouse.service';

// 远程代理相关常量
const REMOTE_ID_SEP = '::';
const REMOTE_TOKEN_HEADER = 'x-db-tool-token';
// 代理请求标记：旧版单行兼容——收到该标记的 getConnections 只返回本服务本地连接。
// 新版多级链路改用 x-db-tool-proxy-chain 记录经过的 URL，既能递归合并又能防环。
const REMOTE_PROXY_HEADER = 'x-db-tool-proxy';
const REMOTE_CHAIN_HEADER = 'x-db-tool-proxy-chain';
const MAX_PROXY_HOPS = 5;

/** 通用路由参数闸门：只有非空字符串能作为 id/库名/表名进入服务层。 */
function requireStringParam(value: any, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw Error(`Missing parameter: ${name}`);
  return value;
}

const REQUIRED_STRING_PARAMS: Record<string, string[]> = {
  '/api/database/executeQuery': ['id', 'sql'],
  '/api/database/getSlowQueries': ['id'],
  '/api/database/clearSlowQueries': ['id'],
  '/api/database/explainQuery': ['id', 'sql'],
  '/api/database/analyzeQueryPlan': ['id', 'sql'],
  '/api/database/getIndexSuggestions': ['id', 'sql'],
  '/api/database/getSlowQueryInsights': ['id'],
  '/api/database/getResourceMetrics': ['id'],
  '/api/database/checkHealth': ['id', 'databaseName'],
  '/api/database/getDatabases': ['id'],
  '/api/database/getDatabaseInfo': ['id', 'database'],
  '/api/database/getTables': ['id', 'database'],
  '/api/database/getTableInfo': ['id', 'database', 'table'],
  '/api/database/getIndexes': ['id', 'database', 'table'],
  '/api/database/createIndex': ['id', 'database', 'table'],
  '/api/database/dropIndex': ['id', 'database', 'table', 'indexName'],
  '/api/database/aggregate': ['id', 'database', 'table'],
  '/api/database/getTableData': ['id', 'database', 'table'],
  '/api/database/insertData': ['id', 'database', 'table'],
  '/api/database/updateData': ['id', 'database', 'table'],
  '/api/database/deleteData': ['id', 'database', 'table'],
  '/api/database/importData': ['id', 'database', 'table'],
  '/api/database/exportTableData': ['id', 'database', 'table'],
  '/api/database/exportTableDataToSQL': ['id', 'database', 'table'],
  '/api/database/exportTableDataToCSV': ['id', 'database', 'table'],
  '/api/database/exportTableDataToJSON': ['id', 'database', 'table'],
  '/api/database/exportTableDataToExcel': ['id', 'database', 'table'],
  '/api/database/getExportProgress': ['jobId'],
  '/api/database/readExportFile': ['path'],
  '/api/database/deleteExportFile': ['path'],
  '/api/database/createDatabase': ['id', 'databaseName'],
  '/api/database/dropDatabase': ['id', 'databaseName'],
  '/api/database/restore': ['id', 'databaseName', 'filePath'],
  '/api/database/backup': ['id', 'databaseName'],
  '/api/database/optimize': ['id', 'databaseName'],
  '/api/database/analyze': ['id', 'databaseName'],
  '/api/database/repair': ['id', 'databaseName'],
  '/api/database/getViews': ['id', 'database'],
  '/api/database/getViewDefinition': ['id', 'database', 'viewName'],
  '/api/database/createView': ['id', 'database', 'viewName', 'definition'],
  '/api/database/dropView': ['id', 'database', 'viewName'],
  '/api/database/getProcedures': ['id', 'database'],
  '/api/database/getProcedureDefinition': ['id', 'database', 'procedureName']
};

function validateStringParams(pathname: string, body: any): void {
  for (const name of REQUIRED_STRING_PARAMS[pathname] || []) {
    requireStringParam(body?.[name], name);
  }
  // 可选库名一旦提供也必须是字符串，避免对象被拼进 SQL/代理路径。
  if (body?.database !== undefined && body.database !== null) requireStringParam(body.database, 'database');
}

// 永不转发的路由：只作用于本地连接配置（无远程对应物或需要本地语义）
const LOCAL_ONLY_ROUTES = new Set<string>([
  '/api/database/getConnection',
  '/api/database/addConnection',
  '/api/database/getSupportedDatabaseTypes'
]);

// 连接配置类路由：复合 id 时转发到远程，但允许直接操作「远程代理配置」本身
const CONNECTION_CONFIG_ROUTES = new Set<string>([
  '/api/database/getConnections',
  '/api/database/getConnection',
  '/api/database/addConnection',
  '/api/database/updateConnection',
  '/api/database/deleteConnection',
  '/api/database/testConnection',
  '/api/database/getSupportedDatabaseTypes'
]);

function isRemoteConnection(conn: any): boolean {
  return !!conn && conn.type === 'remote';
}

/** MySQL/PG 备份恢复会把库名拼进外部命令，必须挡住 shell 元字符与路径分隔符。 */
export function assertSafeDatabaseName(name: string): void {
  // 允许字母/数字/下划线/连字符/点/$/中文字符及常见 Unicode 字母；禁止空白、路径符、shell 元字符、控制字符
  if (!name || name === '.' || name === '..' || /[\s/\\;|&`$()<>'"\x00-\x1f]/.test(name) || !/^[\w.\-\u0080-\uffff]+$/.test(name)) {
    throw Error('数据库名称包含非法字符');
  }
}

/** 监控类接口只允许本地页面/扩展宿主调用，阻止任意网页读取本机 SQL 样本。 */
export function isTrustedLocalRequest(headers?: any): boolean {
  const origin = headers?.origin || headers?.Origin;
  if (!origin) return true; // Electron / VSCode 内进程调用没有 Origin
  try {
    const url = new URL(String(origin));
    if (['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return true;
    return ['vscode-webview:', 'vscode:', 'file:'].includes(url.protocol);
  } catch {
    return false;
  }
}

/** 深拷贝连接 options，并移除不应下发的远程访问令牌（混合版本兼容） */
function cloneOptionsWithoutRemoteToken(options: any): any {
  if (!options || typeof options !== 'object') return options;
  let cloned: any;
  try {
    cloned = JSON.parse(JSON.stringify(options));
  } catch {
    cloned = Array.isArray(options) ? [...options] : { ...options };
  }
  if (cloned && typeof cloned === 'object' && !Array.isArray(cloned)) {
    delete cloned.remoteToken;
  }
  return cloned;
}

/** 从请求中取出被操作连接的 id（body 或路径段） */
export function extractConnId(pathname: string, body: any): string | undefined {
  if (pathname.startsWith('/api/database/truncateTable/') || pathname.startsWith('/api/database/dropTable/')) {
    const parts = pathname.split('/').filter(Boolean);
    return parts[3];
  }
  // health 路径允许 body 为空：复合 id 必须在路径段中可读；有 body.id 时仍保持旧优先级。
  if (pathname.startsWith('/api/database/health/') && body && typeof body.id === 'string') return body.id;
  if (pathname.startsWith('/api/database/health/')) {
    const parts = pathname.split('/').filter(Boolean);
    return parts[3];
  }
  if (pathname.startsWith('/api/database/checkHealth/')) {
    const parts = pathname.split('/').filter(Boolean);
    return parts[3];
  }
  if (body && typeof body.id === 'string') return body.id;
  return undefined;
}

/**
 * 拆分复合 id：proxyId::remoteConnId。
 * remoteConnId 自身可能仍是复合 id（多级代理），必须保留剩余部分，不能用 split 截断。
 */
export function splitProxyId(connId: string): { proxyId: string; remoteConnId: string } | null {
  const idx = connId.indexOf(REMOTE_ID_SEP);
  if (idx <= 0) return null;
  return {
    proxyId: connId.slice(0, idx),
    remoteConnId: connId.slice(idx + REMOTE_ID_SEP.length)
  };
}

/** 判断是否为指向远程的复合 id（proxyId::remoteConnId）；compareSchemas 使用 source/target 两个 id */
async function resolveRemoteProxy(
  pathname: string,
  body: any
): Promise<{ proxyConn: any; remoteConnId: string; forwardedBody?: any } | null> {
  if (LOCAL_ONLY_ROUTES.has(pathname)) return null;
  if (pathname === '/api/database/compareSchemas') {
    const srcId = String(body?.source?.id || '');
    const dstId = String(body?.target?.id || '');
    const srcParts = splitProxyId(srcId);
    const dstParts = splitProxyId(dstId);
    if (!srcParts && !dstParts) return null;
    if (!srcParts || !dstParts) {
      throw new Error('结构对比不支持一端本地、一端远程代理，请选择同一远程服务下的两个连接');
    }
    if (srcParts.proxyId !== dstParts.proxyId) {
      throw new Error('结构对比不支持跨不同远程代理服务，请选择同一远程服务下的两个连接');
    }
    const proxyConn = await connectionService.getConnectionById(srcParts.proxyId);
    if (!proxyConn || !isRemoteConnection(proxyConn)) return null;
    return {
      proxyConn,
      remoteConnId: '',
      forwardedBody: {
        ...body,
        source: { ...body.source, id: srcParts.remoteConnId },
        target: { ...body.target, id: dstParts.remoteConnId },
      },
    };
  }
  const connId = extractConnId(pathname, body);
  if (!connId || !connId.includes(REMOTE_ID_SEP)) return null;
  const parts = splitProxyId(connId);
  if (!parts) return null;
  const proxyConn = await connectionService.getConnectionById(parts.proxyId);
  if (!proxyConn || !isRemoteConnection(proxyConn)) return null;
  return { proxyConn, remoteConnId: parts.remoteConnId };
}

/** 解析远程响应体（远程服务统一返回 { ret, msg, data } 信封） */
function parseRemotePayload(text: string): any {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** 通过 Node 18+ 全局 fetch 调用远程服务 */
async function postRemoteByFetch(
  url: string,
  body: any,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal
    });
    const text = await resp.text();
    const payload = parseRemotePayload(text);
    if (!resp.ok) {
      throw new Error(payload?.msg || `远程服务返回 HTTP ${resp.status}`);
    }
    return payload;
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('远程服务请求超时');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 低版本 Node 没有全局 fetch 时的回退实现。
 * VSCode 1.75-1.84 的扩展宿主内置 Node 16（无全局 fetch），扩展声明支持 ^1.75.0，故保留此路径。
 */
function postRemoteByNodeHttp(
  url: string,
  body: any,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<any> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      reject(new Error(`远程服务地址无效: ${url}`));
      return;
    }
    const payload = Buffer.from(JSON.stringify(body ?? {}));
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: (target.pathname || '/') + (target.search || ''),
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers, 'Content-Length': payload.length }
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { raw += chunk; });
        res.on('end', () => {
          const data = parseRemotePayload(raw);
          const status = res.statusCode || 0;
          if (status < 200 || status >= 300) {
            reject(new Error(data?.msg || `远程服务返回 HTTP ${status}`));
            return;
          }
          resolve(data);
        });
      }
    );
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('远程服务请求超时')); });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/** 统一的远程调用入口：优先全局 fetch，低版本回退 node:http(s)；返回 { ret, msg, data } 信封 */
async function postRemote(
  url: string,
  body: any,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<any> {
  if (typeof fetch === 'function') {
    return await postRemoteByFetch(url, body, headers, timeoutMs);
  }
  return await postRemoteByNodeHttp(url, body, headers, timeoutMs);
}

/** 构造带令牌与链路信息的请求头。proxyMarker=false 时允许对端递归合并自己的代理。 */
export function buildRemoteHeaders(
  proxyConn: any,
  opts: { proxyMarker?: boolean; chain?: string[] } = {}
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (opts.proxyMarker !== false) headers[REMOTE_PROXY_HEADER] = '1';
  const chain = opts.chain || [];
  if (chain.length > 0) headers[REMOTE_CHAIN_HEADER] = chain.join(',');
  const token = proxyConn?.options?.remoteToken;
  if (token) headers[REMOTE_TOKEN_HEADER] = String(token);
  return headers;
}

/** URL 归一化：忽略协议/主机大小写、默认端口与 localhost/127.0.0.1 别名，专用于环路判定。 */
export function normalizeProxyBase(base: string): string {
  try {
    const url = new URL(String(base || ''));
    const hostname = url.hostname.toLowerCase();
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname);
    const host = loopback ? 'loopback' : hostname;
    const defaultPort = (url.protocol === 'https:' && url.port === '443')
      || (url.protocol === 'http:' && url.port === '80');
    const port = url.port && !defaultPort ? `:${url.port}` : '';
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.protocol.toLowerCase()}//${host}${port}${pathname}`;
  } catch {
    return String(base || '').replace(/\/+$/, '');
  }
}

/** 纯判断：base 是否已出现在链路中（用于阻止代理互指导致的递归） */
export function hasProxyLoop(base: string, chain: string[]): boolean {
  const key = normalizeProxyBase(base);
  return !!key && chain.some((item) => normalizeProxyBase(item) === key);
}

/** 纯判断：链路深度是否已达到 5 跳上限（当前 URL 尚未加入 chain） */
export function isProxyHopLimitReached(chain: string[]): boolean {
  return chain.length >= MAX_PROXY_HOPS;
}

function remoteBaseOf(proxyConn: any): string {
  return String(proxyConn?.options?.remoteUrl || '').replace(/\/+$/, '');
}

export function chainFromHeaders(headers?: any): string[] {
  return String(headers?.[REMOTE_CHAIN_HEADER] || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** 把请求原样转发到远程 db_tool 服务端（自动解包远程响应，避免二次包装） */
async function proxyToRemote(
  proxyConn: any,
  remoteConnId: string,
  pathname: string,
  body: any,
  chain: string[] = [],
  bodyOverride?: any
): Promise<any> {
  const base = remoteBaseOf(proxyConn);
  if (!base) throw new Error('远程代理连接缺少 remoteUrl');
  if (hasProxyLoop(base, chain)) throw new Error(`检测到代理环路：${base}`);
  if (isProxyHopLimitReached(chain)) throw new Error(`代理链路超过 ${MAX_PROXY_HOPS} 跳，已中止以防环`);
  const nextChain = [...chain, base];
  let targetPath = pathname;
  if (pathname.startsWith('/api/database/truncateTable/') || pathname.startsWith('/api/database/dropTable/')) {
    const parts = pathname.split('/').filter(Boolean);
    // 不做 URL 编码：连接 id 由本地生成（仅含安全字符），而对端解析路径段时不做 decode，
    // 编码会把 ':' 变成 %3A 导致对端无法解析复合 id。
    parts[3] = remoteConnId;
    targetPath = '/' + parts.join('/');
  }
  const targetBody = bodyOverride ?? { ...body, id: remoteConnId };
  // 大表导出可能远超默认 60s，避免代理链路先把请求掐断
  const timeoutMs = /\/api\/database\/exportTableDataTo/i.test(pathname) ? 30 * 60 * 1000 : 60000;
  const env = await postRemote(
    `${base}${targetPath}`,
    targetBody,
    buildRemoteHeaders(proxyConn, { proxyMarker: false, chain: nextChain }),
    timeoutMs
  );
  if (env && typeof env === 'object' && env.ret && env.ret !== 0) {
    throw new Error(env.msg || '远程服务执行失败');
  }
  return env?.data;
}

/**
 * 拉取远程服务上的连接列表。不发送旧版 proxy 标记，因此远程端会递归合并它自己的代理；
 * 通过 chain 记录已访问的 URL，detect 到环路或超过跳数上限时停止，避免无限递归。
 */
async function fetchRemoteConnections(
  proxyConn: any,
  chain: string[] = []
): Promise<{ list: any[]; error?: string }> {
  const base = remoteBaseOf(proxyConn);
  if (!base) return { list: [], error: '缺少 remoteUrl' };
  if (hasProxyLoop(base, chain)) return { list: [], error: `检测到代理环路：${base}` };
  if (isProxyHopLimitReached(chain)) return { list: [], error: `代理链路超过 ${MAX_PROXY_HOPS} 跳` };
  try {
    const env = await postRemote(
      `${base}/api/database/getConnections`,
      {},
      buildRemoteHeaders(proxyConn, { proxyMarker: false, chain: [...chain, base] }),
      10000
    );
    if (env && env.ret && env.ret !== 0) {
      console.warn('[remote] 获取远程连接列表失败:', env.msg);
      return { list: [], error: env.msg || '远程服务返回错误' };
    }
    return { list: Array.isArray(env?.data) ? env.data : [] };
  } catch (e: any) {
    console.warn('[remote] 获取远程连接列表失败:', e?.message);
    return { list: [], error: e?.message || '远程服务不可达' };
  }
}

/** 网关模式：本地连接列表 = 本地连接 + 各级远程代理暴露的连接（支持 A→B→C 多级链路） */
async function handleGetConnectionsWithProxy(headers?: any): Promise<any[]> {
  const locals = await connectionService.getAllConnections();
  const chain = chainFromHeaders(headers);
  // 并行拉取各远程服务，避免多个远程时串行等待
  const remoteResults = await Promise.all(
    locals.map(conn => (isRemoteConnection(conn) ? fetchRemoteConnections(conn, chain) : Promise.resolve(null)))
  );
  const result: any[] = [];
  locals.forEach((conn, index) => {
    if (!isRemoteConnection(conn)) {
      result.push(conn);
      return;
    }
    const remote = remoteResults[index];
    // 代理配置本身保留（用于编辑/删除），标记 _isProxy
    result.push({ ...conn, _isProxy: true, _remoteError: remote?.error });
    for (const rc of remote?.list || []) {
      // 代理配置本身（含 remoteUrl/token）不能作为可操作的数据库连接暴露；
      // 旧版本可能只靠 type='remote' 标记，混合版本下两种标记都要过滤。
      if (rc.type === 'remote' || rc._isProxy) continue;
      const safe = { ...rc };
      delete safe.password; // 不把远程库的密码下发到客户端
      if (safe.options !== undefined) safe.options = cloneOptionsWithoutRemoteToken(safe.options);
      // 保留远程端已拼好的代理链：A::B::C，而不是把中间跳数丢掉
      const proxyChain = rc._proxyId ? `${conn.id}${REMOTE_ID_SEP}${rc._proxyId}` : conn.id;
      result.push({
        ...safe,
        id: `${conn.id}${REMOTE_ID_SEP}${rc.id}`,
        _proxyId: proxyChain,
        _remote: true,
        _remoteName: rc._remoteName ? `${conn.name} → ${rc._remoteName}` : conn.name,
        _hops: (Number(rc._hops) || 0) + 1
      });
    }
  });
  return result;
}

/** 测试远程代理连接（探活远程服务） */
async function testRemoteConnection(conn: any): Promise<boolean> {
  const base = String(conn.options?.remoteUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('缺少 remoteUrl');
  const env = await postRemote(`${base}/api/database/getConnections`, {}, buildRemoteHeaders(conn), 10000);
  if (env && env.ret && env.ret !== 0) throw new Error(env.msg || '远程服务返回错误');
  return true;
}

// 初始化服务实例
const connectionService = new ConnectionService();
const databaseService = new DatabaseService();

// ---------------- 定时备份（进程内调度） ----------------

interface BackupSchedule {
  id: string;
  connectionId: string;
  databaseName: string;
  intervalMinutes: number;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
}

const BACKUP_SCHEDULE_FILE = 'backup-schedules.json';

function loadBackupSchedules(): BackupSchedule[] {
  try {
    const raw = fs.readFileSync(getDataPath(BACKUP_SCHEDULE_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => s && s.id && s.connectionId) : [];
  } catch {
    return [];
  }
}

// 所有备份计划的 load-modify-save（增删改/手动执行/定时扫描）共用一条串行队列，避免并发覆盖。
let scheduleTaskQueue: Promise<void> = Promise.resolve();
function enqueueScheduleTask<T>(task: () => Promise<T>): Promise<T> {
  const result = scheduleTaskQueue.then(task);
  scheduleTaskQueue = result.then(() => undefined, () => undefined);
  return result;
}

function saveBackupSchedules(schedules: BackupSchedule[]): void {
  ensureDataDir();
  const target = getDataPath(BACKUP_SCHEDULE_FILE);
  const temp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(schedules, null, 2), 'utf8');
    fs.renameSync(temp, target);
  } catch (e) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // 临时文件可能尚未创建或已被清理，忽略二次错误
    }
    throw e;
  }
}

const inFlightScheduleIds = new Set<string>();

/** 执行单个计划：成功才更新 lastRunAt，失败时保留原值供下一分钟重试。 */
async function executeBackupSchedule(schedule: BackupSchedule): Promise<string> {
  if (inFlightScheduleIds.has(schedule.id)) throw new Error(`备份计划正在执行: ${schedule.id}`);
  inFlightScheduleIds.add(schedule.id);
  try {
    const result = await databaseService.backupDatabase(schedule.connectionId, schedule.databaseName, {
      scheduleId: schedule.id
    });
    schedule.lastRunAt = Date.now();
    return result;
  } finally {
    inFlightScheduleIds.delete(schedule.id);
  }
}

let backupSweepRunning = false;

/** 用原子创建占位文件抢占同一间隔的备份机会，避免 CLI / VSCode / 桌面端同时补跑。 */
function claimBackupSlot(schedule: BackupSchedule, intervalMs: number): string | null {
  const slot = Math.floor(Date.now() / intervalMs);
  ensureDataDir();
  const lock = getDataPath(`.backup-claim-${schedule.id}-${slot}`);
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
    return lock;
  } catch (error: any) {
    if (error?.code === 'EEXIST') return null;
    throw error;
  }
}

/** 清理崩溃遗留的抢占标记（超过 7 天）。 */
function cleanupStaleBackupClaims(): void {
  try {
    const dir = getDataDir();
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const isClaim = entry.name.startsWith('.backup-claim-');
      const isTempRestore = entry.name.startsWith('.restore-') && entry.name.endsWith('.sql');
      if (!isClaim && !isTempRestore) continue;
      const full = path.join(dir, entry.name);
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
    }
  } catch {
    // 清理失败不影响调度
  }
}
cleanupStaleBackupClaims();

/** 每分钟检查一次到期的计划；仅在本服务进程存活期间运行。 */
async function runDueBackups(): Promise<void> {
  if (backupSweepRunning) return; // 全局重入保护：上一轮未结束（含备份 I/O）时直接跳过本次 tick
  backupSweepRunning = true;
  try {
    await enqueueScheduleTask(async () => {
      const schedules = loadBackupSchedules();
      const now = Date.now();
      let changed = false;
      for (const s of schedules) {
        if (!s.enabled || inFlightScheduleIds.has(s.id)) continue;
        const intervalMs = Math.max(1, Number(s.intervalMinutes) || 60) * 60 * 1000;
        if (now - (s.lastRunAt || 0) < intervalMs) continue;
        const lock = claimBackupSlot(s, intervalMs);
        if (!lock) continue;
        try {
          await executeBackupSchedule(s);
          changed = true;
        } catch (e: any) {
          try { fs.unlinkSync(lock); } catch { /* 失败时允许下一轮重试 */ }
          console.warn(`[backup-schedule] ${s.connectionId}/${s.databaseName} 备份失败:`, e?.message || e);
        }
      }
      if (changed) saveBackupSchedules(schedules);
    });
  } finally {
    backupSweepRunning = false;
  }
}

const backupScheduler = setInterval(() => {
  runDueBackups().catch((e: any) => {
    console.warn('[backup-schedule] 定时检查失败:', e?.message || e);
  });
}, 60 * 1000);
// 不阻止进程退出（VSCode 扩展宿主 / CLI 也会导入本模块）
(backupScheduler as any).unref?.();

// 启动时立即检查一次到期计划：此前最长要等 60 秒才补跑，关闭服务期间的到期备份会被错过。
void runDueBackups().catch((e: any) => {
  console.warn('[backup-schedule] 启动补跑失败:', e?.message || e);
});

// ---------------- 备份文件与服务端恢复 ----------------

const BACKUP_DIR = 'backups';

/** 恢复接口只允许读取数据目录 backups/ 下的文件，避免任意路径读取（含符号链接逃逸）。 */
export function resolveBackupPath(filePath: string): string {
  const base = path.resolve(getDataPath(BACKUP_DIR));
  const candidate = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(base, filePath);
  // 文件可能尚不存在：取最近一个存在的祖先做 realpath 再拼回剩余部分，保证 macOS /tmp -> /private/tmp 这类符号链接不会造成误拒
  const realPathOf = (target: string): string => {
    let current = path.resolve(target);
    const trailing: string[] = [];
    while (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) return target;
      trailing.unshift(path.basename(current));
      current = parent;
    }
    return path.join(fs.realpathSync(current), ...trailing);
  };
  const realBase = realPathOf(base);
  const realCandidate = realPathOf(candidate);
  const lower = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const prefix = lower(realBase) + lower(path.sep);
  if (!lower(realCandidate).startsWith(prefix)) throw Error('备份文件路径不合法');
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) throw Error(`备份文件不存在: ${filePath}`);
  return candidate;
}

/** 枚举服务端备份文件，供 UI 选择恢复源。 */
function listBackupFiles(): Array<{ name: string; path: string; size: number; createdAt: number }> {
  const dir = getDataPath(BACKUP_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
    .map(entry => {
      const full = path.join(dir, entry.name);
      const stat = fs.statSync(full);
      return { name: entry.name, path: full, size: stat.size, createdAt: stat.mtimeMs };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** 去掉行注释与块注释，避免注释里的 "INSERT INTO secrets" 被当成真实表引用。 */
export function stripSqlComments(statement: string): string {
  return statement.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** 引用标识符：`a``b` / "a""b" / [a]]b] / 裸标识符。 */
const IDENT_SOURCE = String.raw`(?:` + '`(?:[^`]|``)+`|"(?:[^"]|"")+"|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';

/** 去掉标识符的引用符并还原转义（`` -> `，"" -> "）。 */
function unquoteIdentifier(text: string): string {
  if (text.startsWith('`') && text.endsWith('`')) return text.slice(1, -1).replace(/``/g, '`');
  if (text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1).replace(/""/g, '"');
  if (text.startsWith('[') && text.endsWith(']')) return text.slice(1, -1).replace(/\]\]/g, ']');
  return text;
}

/** 从限定名（如 `db`.`users`）中取出最后一段作为表名（保留原始大小写）。 */
function tableNameFromQualified(text: string): string | undefined {
  const identifiers = text.match(new RegExp(IDENT_SOURCE, 'g'));
  if (!identifiers?.length) return undefined;
  return unquoteIdentifier(identifiers[identifiers.length - 1]);
}

/**
 * 从 SQL 语句中找出主要目标表；无表引用的语句（SET/BEGIN/COMMIT/CREATE DATABASE）会被保留。
 * 动词与 TABLE 关键字必须一起匹配，否则 CREATE TABLE users 会把 "TABLE" 误认成表名。
 */
export function statementTableRefs(statement: string): string[] {
  const clean = stripSqlComments(statement);
  const qualified = String.raw`(?:${IDENT_SOURCE}\s*\.\s*)*${IDENT_SOURCE}`;
  const patterns = [
    String.raw`\b(?:CREATE|ALTER|DROP|TRUNCATE)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(${qualified})`,
    String.raw`\bINSERT\s+INTO\s+(${qualified})`,
    String.raw`\bUPDATE\s+(${qualified})\s+SET\b`,
    String.raw`\bDELETE\s+FROM\s+(${qualified})`,
    String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${IDENT_SOURCE}\s+ON\s+(${qualified})`,
    String.raw`\bDROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?${IDENT_SOURCE}\s+ON\s+(${qualified})`
  ];
  const refs: string[] = [];
  for (const source of patterns) {
    const re = new RegExp(source, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(clean)) !== null) {
      const name = tableNameFromQualified(match[1] || '');
      if (name) refs.push(name);
    }
  }
  return refs;
}

/** 按表过滤 SQL 备份，写入临时文件后交给方言原生恢复流程执行。 */
function filterSqlBackupByTables(sourcePath: string, tables: string[]): string {
  const wanted = new Set(tables.map(name => name.toLowerCase()));
  const statements = ClickHouseService.splitSqlStatements(fs.readFileSync(sourcePath, 'utf8'));
  const kept = statements.filter(stmt => {
    const refs = statementTableRefs(stmt);
    return refs.length === 0 || refs.some(ref => wanted.has(ref.toLowerCase()));
  });
  if (!kept.length) throw Error('选中的表在备份文件中没有对应语句');
  const tempFile = path.join(getDataPath(BACKUP_DIR), `.restore-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`);
  fs.writeFileSync(tempFile, kept.join(';\n') + '\n', 'utf8');
  return tempFile;
}

/** 限定名（schema.table）逐段引用，不能把整个名字塞进一对引号。 */
export function quoteRestoreIdentifier(name: string, dbType: string): string {
  return name.split('.').map(part => {
    if (/^(mysql|mariadb|clickhouse)$/i.test(dbType)) return `\`${part.replace(/`/g, '``')}\``;
    if (/^mssql$/i.test(dbType)) return `[${part.replace(/]/g, ']]')}]`;
    return `"${part.replace(/"/g, '""')}"`;
  }).join('.');
}

/** dropExisting：恢复前删除目标表（仅 SQL 备份可按表执行）。 */
async function dropTablesBeforeRestore(connectionId: string, databaseName: string, tables: string[]): Promise<void> {
  if (!tables.length) return;
  const dataSource = await (databaseService as any).connectionService.getActiveConnection(connectionId, databaseName);
  const dbType = String(dataSource.options?.type || '');
  const oracle = /^oracle$/i.test(dbType);
  for (const table of tables) {
    const quoted = quoteRestoreIdentifier(table, dbType);
    // Oracle 12c/19c 不支持 DROP TABLE IF EXISTS；表不存在时忽略 ORA-00942。
    const sql = oracle ? `DROP TABLE ${quoted}` : `DROP TABLE IF EXISTS ${quoted}`;
    try {
      await databaseService.executeQuery(connectionId, sql, databaseName, 'internal');
    } catch (error: any) {
      const message = String(error?.message || error);
      if (!oracle || !/ORA-00942|table or view does not exist/i.test(message)) throw error;
    }
  }
}

/** Web 端另存为流程使用的中间文件目录，与用户主动选择目录的导出文件隔离 */
function getExportTempDir(): string {
  return path.join(getDataPath('exports'), '.tmp');
}

/** 清理崩溃等异常情况下遗留的临时导出文件，避免长期堆积 */
function cleanupExportTempFiles(): void {
  const tmpDir = getExportTempDir();
  if (!fs.existsSync(tmpDir)) return;
  const ttlHours = Math.max(1, Number(process.env.DB_TOOL_EXPORT_TMP_TTL_HOURS) || 24);
  const cutoff = Date.now() - ttlHours * 60 * 60 * 1000;
  try {
    for (const entry of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(tmpDir, entry.name);
      try {
        if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
      } catch { /* 文件可能已被清理，忽略 */ }
    }
  } catch { /* 目录不可读时静默跳过 */ }
}
cleanupExportTempFiles();
const exportTempSweeper = setInterval(cleanupExportTempFiles, 60 * 60 * 1000);
(exportTempSweeper as any).unref?.();


/** 包一层导出调用：保持原有「返回文件路径」的响应契约，同时记录可轮询的进度。 */
async function runTableExport<T>(options: any, exportFn: (opts: any) => Promise<T>): Promise<T> {
  const jobId = typeof options?.jobId === 'string' ? options.jobId : undefined;
  const exportOpts: any = { ...(options || {}), jobId };
  // Web 端导出只作为另存为的中间产物，写到隔离的临时目录，完成后由前端清理
  if (exportOpts.temp === true) {
    exportOpts.path = getExportTempDir();
    delete exportOpts.temp;
  }
  startExportJob(jobId);
  try {
    const result = await exportFn(exportOpts);
    finishExportJob(jobId, 'completed', { path: typeof result === 'string' ? result : undefined });
    return result;
  } catch (error: any) {
    finishExportJob(jobId, 'failed', { message: error?.message || String(error) });
    throw error;
  }
}

// 数据库相关路由处理
export async function handleDatabaseRoutes(
  pathname: string,
  body: any,
  headers?: any,
  onProgress?: (event: { text: string; progress?: number }) => void
) {
  try {
    const locale = resolveLocale(headers, body);
    // 远程访问令牌校验（仅当远程服务端设置了 DB_TOOL_REMOTE_TOKEN 且请求经由 HTTP 入口时生效）
    const envToken = process.env.DB_TOOL_REMOTE_TOKEN;
    if (envToken && headers) {
      const incoming = String(headers[REMOTE_TOKEN_HEADER] || headers['x-db-tool-token'] || '');
      if (incoming !== envToken) {
        throw new Error('远程访问令牌无效');
      }
    }

    validateStringParams(pathname, body);

    // /api/database/readExportFile：浏览器端“另存为”时读取已生成的导出文件
    if (pathname === '/api/database/readExportFile') {
      const exportsDir = path.resolve(getDataPath('exports'));
      const filePath = path.resolve(requireStringParam(body.path, 'path'));
      if (filePath !== exportsDir && !filePath.startsWith(exportsDir + path.sep)) {
        throw new Error('只能读取导出目录中的文件');
      }
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) throw new Error('导出文件不存在或已失效');
      return {
        filename: path.basename(filePath),
        data: fs.readFileSync(filePath).toString('base64')
      };
    }

    // /api/database/deleteExportFile：浏览器端另存为完成后删除中间文件
    if (pathname === '/api/database/deleteExportFile') {
      const tmpDir = path.resolve(getExportTempDir());
      const filePath = path.resolve(requireStringParam(body.path, 'path'));
      if (filePath !== tmpDir && !filePath.startsWith(tmpDir + path.sep)) {
        throw new Error('只能删除临时导出文件');
      }
      if (!fs.existsSync(filePath)) return true;
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) throw new Error('目标不是临时导出文件');
      fs.unlinkSync(filePath);
      return true;
    }

    if (pathname.startsWith('/api/database/checkHealth/')) {
      const parts = pathname.split('/').filter(Boolean);
      requireStringParam(parts[3], 'id');
      requireStringParam(parts[4], 'databaseName');
    }

    // 网关模式：合并远程服务暴露的连接
    if (pathname === '/api/database/getConnections') {
      // 请求本身来自代理时不再二次合并，避免远程地址指向自身(或互指)造成无限递归
      if (headers && headers[REMOTE_PROXY_HEADER]) {
        return await connectionService.getAllConnections();
      }
      return await handleGetConnectionsWithProxy(headers);
    }

    // 远程代理连接本身的测试：直接探活远程服务
    if (pathname === '/api/database/testConnection' && body && isRemoteConnection(body)) {
      return await testRemoteConnection(body);
    }

    // 备份/恢复文件保存在执行服务的本机数据目录；经代理转发会导致文件列表与目标库不在同一台机器，故仅限本地服务端连接
    if (pathname === '/api/database/backup' || pathname === '/api/database/restore') {
      const connId = extractConnId(pathname, body);
      if (connId && connId.includes(REMOTE_ID_SEP)) {
        throw Error(tr(locale, '备份与恢复仅支持本地服务端的连接，不能用于远程代理连接', 'Backup and restore only support local server connections, not remote proxy connections'));
      }
    }

    // 复合 id（proxyId::remoteConnId）→ 转发到远程：
    // 覆盖数据操作（查询/建表/改结构等）与连接配置的增删改
    const proxy = await resolveRemoteProxy(pathname, body);
    if (proxy) {
      // 远程导出：本地登记 job 并记录路由，让客户端轮询能转发到真正写文件的远程服务
      const localJobId = /\/api\/database\/exportTableDataTo/i.test(pathname)
        ? (typeof body?.options?.jobId === 'string' ? body.options.jobId : undefined)
        : undefined;
      let forwardedBody = body;
      if (localJobId) {
        startExportJob(localJobId);
        const remoteJobId = `${proxy.proxyConn.id}::${localJobId}`;
        linkExportJob(localJobId, {
          proxyConnId: proxy.proxyConn.id,
          remoteConnId: proxy.remoteConnId,
          remoteJobId
        });
        forwardedBody = { ...body, options: { ...(body.options || {}), jobId: remoteJobId } };
      }
      return await proxyToRemote(
        proxy.proxyConn,
        proxy.remoteConnId,
        pathname,
        forwardedBody,
        chainFromHeaders(headers),
        proxy.forwardedBody
      );
    }

    // 对「远程代理配置」本身做数据操作时给出明确提示（配置本身的增删改是允许的）
    if (!CONNECTION_CONFIG_ROUTES.has(pathname)) {
      const connId = extractConnId(pathname, body);
      if (connId && !connId.includes(REMOTE_ID_SEP)) {
        const conn = await connectionService.getConnectionById(connId);
        if (conn && isRemoteConnection(conn)) {
          if (pathname === '/api/database/closeConnection') return true; // 代理配置本身无需关闭
          throw new Error(`请选择「${conn.name}」代理下的具体数据库连接进行操作`);
        }
      }
    }

    // /api/database/getConnection
    if (pathname === '/api/database/getConnection') {
      const { id } = body;
      const result = await connectionService.getConnectionById(id);
      return result;
    }

    // /api/database/addConnection
    if (pathname === '/api/database/addConnection') {
      const result = await connectionService.addConnection(body);
      return result;
    }

    // /api/database/updateConnection
    if (pathname === '/api/database/updateConnection') {
      const { id, ...updates } = body;
      if (!id) throw Error('Missing parameter: id');
      const result = await connectionService.updateConnection(id, updates);
      return result;
    }

    // /api/database/deleteConnection
    if (pathname === '/api/database/deleteConnection') {
      const { id } = body;
      if (!id) throw Error('Missing parameter: id');
      await connectionService.deleteConnection(id);
      return true;
    }

    // /api/database/testConnection
    if (pathname === '/api/database/testConnection') {
      const result = await connectionService.testConnection(body);
      return result;
    }

    // /api/database/health/:id/:database（或 ?id=...）——连通性探活。
    // 客户端 checkDatabaseHealth 早在 UI 前就声明了此路由，但此前服务端没有实现。
    if (pathname === '/api/database/health' || pathname.startsWith('/api/database/health/')) {
      const parts = pathname.split('/').filter(Boolean);
      const id = extractConnId(pathname, body);
      if (!id) throw Error('Missing parameter: id');
      const database = body?.database || parts[4];
      if (database) {
        // 指定库时真正连接并读取库信息，失败由 getDatabaseInfo 抛出异常返回。
        const info = await databaseService.getDatabaseInfo(id, database);
        if (!info) throw Error(`数据库不存在: ${database}`);
        return { healthy: true, database };
      }
      // 未指定库时保留列库检查，适用于关系型与文档型；不执行方言专有 SQL。
      const databases = await databaseService.getDatabases(id);
      return { healthy: true, databaseCount: Array.isArray(databases) ? databases.length : 0 };
    }

    // /api/database/getDatabases
    if (pathname === '/api/database/getDatabases') {
      const { id } = body;
      if (!id) throw Error('Missing parameter: id');
      const result = await databaseService.getDatabases(id);
      return result;
    }

    // /api/database/getDatabaseInfo
    if (pathname === '/api/database/getDatabaseInfo') {
      const { id, database } = body;
      if (!id || !database) throw Error('Missing parameters: id, database');
      const result = await databaseService.getDatabaseInfo(id, database);
      return result;
    }

    // /api/database/getTables
    if (pathname === '/api/database/getTables') {
      const { id, database } = body;
      if (!id || !database) throw Error('Missing parameters: id, database');
      const result = await databaseService.getTables(id, database);
      return result;
    }

    // /api/database/getTableInfo
    if (pathname === '/api/database/getTableInfo') {
      const { id, database, table } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');
      const result = await databaseService.getTableInfo(id, database, table);
      return result;
    }

    // ---- 文档型（MongoDB）索引与聚合：统一走方言 service，未实现的方言会明确报错 ----

    // /api/database/getIndexes
    if (pathname === '/api/database/getIndexes') {
      const { id, database, table } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);
      return await dbService.getIndexes(dataSource, database, table);
    }

    // /api/database/createIndex
    if (pathname === '/api/database/createIndex') {
      const { id, database, table, keys, options } = body;
      if (!id || !database || !table || !keys) throw Error('Missing parameters: id, database, table, keys');
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);
      const name = await dbService.createIndex(dataSource, database, table, keys, options);
      return { success: true, name };
    }

    // /api/database/dropIndex
    if (pathname === '/api/database/dropIndex') {
      const { id, database, table, indexName } = body;
      if (!id || !database || !table || !indexName) throw Error('Missing parameters: id, database, table, indexName');
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);
      await dbService.dropIndex(dataSource, database, table, indexName);
      return { success: true };
    }

    // /api/database/aggregate
    if (pathname === '/api/database/aggregate') {
      const { id, database, table, pipeline } = body;
      if (!id || !database || !table || !pipeline) throw Error('Missing parameters: id, database, table, pipeline');
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);
      return await dbService.aggregate(dataSource, database, table, pipeline);
    }

    // /api/database/getTableData
    if (pathname === '/api/database/getTableData') {
      const { id, database, table, page = 1, pageSize = 100, where, orderBy } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');
      const result = await databaseService.getTableData(id, database, table, page, pageSize, where, orderBy);
      return result;
    }

    // /api/database/executeQuery
    if (pathname === '/api/database/executeQuery') {
      const { id, sql, database } = body;
      if (!id || !sql) throw Error('Missing parameters: id, sql');
      if (!sql.trim()) throw Error('SQL语句不能为空');
      const result = await databaseService.executeQuery(id, sql, database, 'editor');
      return result;
    }

    // /api/database/getSlowQueries —— 本进程采集的慢查询（仅本地、仅指定连接）
    if (pathname === '/api/database/getSlowQueries') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id, minDurationMs = 2000, limit = 50 } = body;
      if (!id) throw Error('Missing parameter: id');
      return databaseService.getSlowQueries(id, Number(minDurationMs), Number(limit));
    }

    // /api/database/clearSlowQueries
    if (pathname === '/api/database/clearSlowQueries') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id } = body;
      if (!id) throw Error('Missing parameter: id');
      return { cleared: databaseService.clearSlowQueries(id) };
    }

    // /api/database/explainQuery —— 只读执行计划
    if (pathname === '/api/database/explainQuery') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id, sql, database } = body;
      if (!id || !sql) throw Error('Missing parameters: id, sql');
      return await databaseService.explainQuery(id, sql, database);
    }

    // /api/database/analyzeQueryPlan —— 执行计划树 + 索引建议 + 慢查询归因
    if (pathname === '/api/database/analyzeQueryPlan') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id, sql, database } = body;
      if (!id || !sql) throw Error('Missing parameters: id, sql');
      return await databaseService.analyzeQueryPlan(id, sql, database);
    }

    // /api/database/getIndexSuggestions —— 只取索引建议
    if (pathname === '/api/database/getIndexSuggestions') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id, sql, database } = body;
      if (!id || !sql) throw Error('Missing parameters: id, sql');
      return await databaseService.getIndexSuggestions(id, sql, database);
    }

    // /api/database/getSlowQueryInsights —— 按脱敏 SQL 聚合的慢查询归因
    if (pathname === '/api/database/getSlowQueryInsights') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id, limit = 20 } = body;
      if (!id) throw Error('Missing parameter: id');
      return databaseService.getSlowQueryInsights(id, Number(limit));
    }

    // /api/database/getResourceMetrics —— 只读资源指标（逐项降级）
    if (pathname === '/api/database/getResourceMetrics') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { id, database } = body;
      if (!id) throw Error('Missing parameter: id');
      return await databaseService.getResourceMetrics(id, database);
    }

    // /api/database/closeConnection
    if (pathname === '/api/database/closeConnection') {
      const { id } = body;
      if (!id) throw Error('Missing parameter: id');
      await connectionService.closeConnection(id);
      await connectionService.closeAllConnectionsForId(id);
      return true;
    }

    // /api/database/getSupportedDatabaseTypes
    if (pathname === '/api/database/getSupportedDatabaseTypes') {
      const types = databaseService.getSupportedDatabaseTypes();
      return types;
    }

    // /api/database/createDatabase
    if (pathname === '/api/database/createDatabase') {
      const { id, databaseName, options } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      await databaseService.createDatabase(id, databaseName, options);
      return { success: true };
    }

    // /api/database/dropDatabase
    if (pathname === '/api/database/dropDatabase') {
      const { id, databaseName } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      await databaseService.dropDatabase(id, databaseName);
      return { success: true };
    }

    // /api/database/exportSchema
    if (pathname === '/api/database/exportSchema') {
      const { id, databaseName } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      const schema = await databaseService.exportSchema(id, databaseName);
      return { success: true, schema };
    }

    // /api/database/exportTableSchema —— 单表结构导出，与整库导出共用 emitCreateDdl
    if (pathname === '/api/database/exportTableSchema') {
      const { id, databaseName, tableName } = body;
      if (!id || !databaseName || !tableName) throw Error('Missing parameters: id, databaseName, tableName');
      const schema = await databaseService.exportTableSchema(id, databaseName, tableName);
      return { success: true, schema };
    }

    // /api/database/compareSchemas —— 纯计算：source(基准) → target(目标态) 的结构差异与迁移 DDL
    if (pathname === '/api/database/compareSchemas') {
      const src = body?.source || {};
      const dst = body?.target || {};
      const srcId = requireStringParam(src.id, 'source.id');
      const dstId = requireStringParam(dst.id, 'target.id');
      const srcDb = requireStringParam(src.database, 'source.database');
      const dstDb = requireStringParam(dst.database, 'target.database');
      const [srcCfg, dstCfg] = await Promise.all([
        connectionService.getConnectionById(srcId),
        connectionService.getConnectionById(dstId),
      ]);
      if (dataModelOf(String(srcCfg?.type)) === 'document' || dataModelOf(String(dstCfg?.type)) === 'document') {
        throw new Error('文档数据库（MongoDB）没有固定表结构，不支持 Schema Diff');
      }
      const srcDs = await databaseService['connectionService'].getActiveConnection(srcId, srcDb);
      const dstDs = await databaseService['connectionService'].getActiveConnection(dstId, dstDb);
      const srcKind = getDialectInfo(String(srcDs.options.type)).kind;
      const dstKind = getDialectInfo(String(dstDs.options.type)).kind;
      const srcSvc = databaseService['getDatabaseService'](String(srcDs.options.type));
      const dstSvc = databaseService['getDatabaseService'](String(dstDs.options.type));
      const [srcTableList, dstTableList] = await Promise.all([
        srcSvc.getTables(srcDs, srcDb),
        dstSvc.getTables(dstDs, dstDb),
      ]);
      const byName = (list: any[]) => new Map<string, any>((list || []).map((t) => [String(t?.name ?? ''), t]));
      const srcTables = byName(srcTableList);
      const dstTables = byName(dstTableList);
      const quoteIdent = (name: string) => {
        if (dstKind === 'mysql' || dstKind === 'clickhouse') return '`' + name.replace(/`/g, '``') + '`';
        if (dstKind === 'mssql') return '[' + name.replace(/]/g, ']]') + ']';
        if (dstKind === 'oracle') return '"' + name.toUpperCase().replace(/"/g, '""') + '"';
        return '"' + name.replace(/"/g, '""') + '"';
      };
      const added: string[] = [];
      const dropped: string[] = [];
      const modified: any[] = [];
      const ddl: string[] = [];

      for (const [name, dstTable] of dstTables) {
        if (!name || srcTables.has(name)) continue;
        const cols = await dstSvc.getColumns(dstDs, dstDb, name);
        const canonical = canonicalizeTableEntity({ name, comment: dstTable?.comment, columns: cols });
        added.push(name);
        ddl.push(...emitCreateDdl(dstKind, canonical));
      }
      for (const name of srcTables.keys()) {
        if (!name || dstTables.has(name)) continue;
        dropped.push(name);
        ddl.push(`DROP TABLE ${quoteIdent(name)};`);
      }
      for (const [name, srcTable] of srcTables) {
        if (!name || !dstTables.has(name)) continue;
        const dstTable = dstTables.get(name);
        const [srcCols, dstCols] = await Promise.all([
          srcSvc.getColumns(srcDs, srcDb, name),
          dstSvc.getColumns(dstDs, dstDb, name),
        ]);
        const original = canonicalizeTableEntity({ name, comment: srcTable?.comment, columns: srcCols });
        const desired = canonicalizeTableEntity({ name, comment: dstTable?.comment, columns: dstCols });
        const changeSet = diffTable(original, desired);
        const statements = emitAlterDdl(dstKind, original, desired);
        if (statements.length) {
          modified.push({ name, changeSet, ddl: statements });
          ddl.push(...statements);
        }
      }
      return {
        source: { ...src, kind: srcKind },
        target: { ...dst, kind: dstKind },
        crossDialect: srcKind !== dstKind,
        addedTables: added,
        droppedTables: dropped,
        modifiedTables: modified,
        ddl,
      };
    }

    // /api/database/viewLogs
    if (pathname === '/api/database/viewLogs') {
      const { id, databaseName, limit = 100 } = body;
      if (!id) throw Error('Missing parameter: id');
      const logs = await databaseService.viewLogs(id, databaseName, limit);
      return { success: true, logs };
    }

    // /api/database/backup
    if (pathname === '/api/database/backup') {
      const { id, databaseName, options } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      assertSafeDatabaseName(databaseName);
      const result = await databaseService.backupDatabase(id, databaseName, {
        ...options,
        locale,
        ...(onProgress ? { onProgress } : {})
      });
      return { success: true, result };
    }

    // 定时备份计划：配置持久化在数据目录，调度由本进程每分钟检查一次
    if (pathname === '/api/database/getBackupSchedules') {
      return { schedules: loadBackupSchedules() };
    }
    if (pathname === '/api/database/addBackupSchedule') {
      const { connectionId, databaseName, intervalMinutes = 60, enabled = true } = body || {};
      if (!connectionId || !databaseName) throw Error('Missing parameters: connectionId, databaseName');
      return await enqueueScheduleTask(async () => {
        const schedules = loadBackupSchedules();
        const item: BackupSchedule = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          connectionId,
          databaseName,
          intervalMinutes: Math.max(1, Math.floor(Number(intervalMinutes) || 60)),
          enabled: !!enabled,
          createdAt: Date.now()
        };
        schedules.push(item);
        saveBackupSchedules(schedules);
        return { schedule: item };
      });
    }
    if (pathname === '/api/database/updateBackupSchedule') {
      const { id, ...updates } = body || {};
      if (!id) throw Error('Missing parameter: id');
      return await enqueueScheduleTask(async () => {
        const schedules = loadBackupSchedules();
        const item = schedules.find((s) => s.id === id);
        if (!item) throw Error(`备份计划不存在: ${id}`);
        // 只接受可编辑字段，禁止外部改写 lastRunAt / createdAt / id 等运行时字段。
        if (updates.connectionId !== undefined) item.connectionId = String(updates.connectionId);
        if (updates.databaseName !== undefined) item.databaseName = String(updates.databaseName);
        if (updates.intervalMinutes !== undefined) {
          item.intervalMinutes = Math.max(1, Math.floor(Number(updates.intervalMinutes) || 60));
        }
        if (updates.enabled !== undefined) item.enabled = !!updates.enabled;
        saveBackupSchedules(schedules);
        return { schedule: item };
      });
    }
    if (pathname === '/api/database/deleteBackupSchedule') {
      const { id } = body || {};
      if (!id) throw Error('Missing parameter: id');
      return await enqueueScheduleTask(async () => {
        const schedules = loadBackupSchedules();
        const kept = schedules.filter((s) => s.id !== id);
        if (kept.length === schedules.length) throw Error(`备份计划不存在: ${id}`);
        saveBackupSchedules(kept);
        return { success: true };
      });
    }
    if (pathname === '/api/database/runBackupSchedule') {
      const { id } = body || {};
      if (!id) throw Error('Missing parameter: id');
      return await enqueueScheduleTask(async () => {
        const schedules = loadBackupSchedules();
        const schedule = schedules.find((s) => s.id === id);
        if (!schedule) throw Error(`备份计划不存在: ${id}`);
        const result = await executeBackupSchedule(schedule);
        saveBackupSchedules(schedules);
        return { success: true, result };
      });
    }

    // 枚举服务端备份文件，供 UI 选择恢复源（备份文件属于本机资源，不接受远程代理转发）
    if (pathname === '/api/database/listBackups') {
      if (headers && headers[REMOTE_PROXY_HEADER]) {
        throw Error(tr(locale, '备份文件仅允许从服务端本地访问', 'Backup files can only be accessed from the local server'));
      }
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      return { files: listBackupFiles() };
    }

    // /api/database/restore：支持按表恢复与恢复前删表（仅 SQL 备份）
    if (pathname === '/api/database/restore') {
      if (headers && headers[REMOTE_PROXY_HEADER]) {
        throw Error(tr(locale, '备份文件仅允许从服务端本地访问', 'Backup files can only be accessed from the local server'));
      }
      const { id, databaseName, filePath, options } = body;
      if (!id || !databaseName || !filePath) throw Error('Missing parameters: id, databaseName, filePath');
      assertSafeDatabaseName(databaseName);
      const resolved = resolveBackupPath(filePath);
      const tables: string[] = Array.isArray(options?.tables)
        ? options.tables.filter((name: any) => typeof name === 'string' && name.trim())
        : [];
      const sqlBackup = /\.(sql|txt)$/i.test(resolved);
      if (tables.length && !sqlBackup) {
        throw Error(tr(locale, '该备份格式不支持按表恢复', 'This backup format does not support restoring selected tables'));
      }
      if (options?.dropExisting && !tables.length) {
        throw Error(tr(locale, '覆盖恢复需要先选择要恢复的表', 'Select tables to restore before enabling overwrite mode'));
      }

      let target = resolved;
      let tempFile = '';
      try {
        if (tables.length) {
          tempFile = filterSqlBackupByTables(resolved, tables);
          target = tempFile;
        }
        if (options?.dropExisting) {
          await dropTablesBeforeRestore(id, databaseName, tables);
        }
        await databaseService.restoreDatabase(id, databaseName, target, {
          ...options,
          locale,
          ...(onProgress ? { onProgress } : {})
        });
        reportExportRows(options?.jobId, 1, 'restoring');
        return { success: true };
      } finally {
        if (tempFile) {
          try { fs.unlinkSync(tempFile); } catch { /* 临时文件可能已被清理 */ }
        }
      }
    }

    // /api/database/getStats
    if (pathname === '/api/database/getStats') {
      const { id, databaseName } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      const stats = await databaseService.getDatabaseStats(id, databaseName);
      return { success: true, stats };
    }

    // /api/database/optimize
    if (pathname === '/api/database/optimize') {
      const { id, databaseName } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      const results = await databaseService.optimizeDatabase(id, databaseName);
      return { success: true, results };
    }

    // /api/database/analyze
    if (pathname === '/api/database/analyze') {
      const { id, databaseName } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      const results = await databaseService.analyzeTables(id, databaseName);
      return { success: true, results };
    }

    // /api/database/repair
    if (pathname === '/api/database/repair') {
      const { id, databaseName } = body;
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      const results = await databaseService.repairTables(id, databaseName);
      return { success: true, results };
    }

    // /api/database/checkHealth —— 只读健康检查（完整性/索引有效性/明确降级）
    // 同时接受 POST body 与 /checkHealth/:id/:database 路径，和旧 health 路由风格保持一致。
    if (pathname === '/api/database/checkHealth' || pathname.startsWith('/api/database/checkHealth/')) {
      const parts = pathname.split('/').filter(Boolean);
      const id = extractConnId(pathname, body);
      const databaseName = body?.databaseName || body?.database || parts[4];
      if (!id || !databaseName) throw Error('Missing parameters: id, databaseName');
      return await databaseService.checkDatabaseHealth(id, databaseName);
    }

    // /api/database/exportTableData
    if (pathname === '/api/database/exportTableData') {
      const { id, database, table, format = 'json', where } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');

      // 获取所有数据
      const result = await databaseService.getTableData(id, database, table, 1, 10000, where);
      return result;
    }

    // /api/database/getExportProgress —— 导出进行中时由客户端轮询
    if (pathname === '/api/database/getExportProgress') {
      const localJobId = body?.jobId;
      const route = getExportJobRoute(localJobId);
      if (route) {
        try {
          const proxyConn = await connectionService.getConnectionById(route.proxyConnId);
          if (proxyConn && isRemoteConnection(proxyConn)) {
            const remote: any = await proxyToRemote(
              proxyConn,
              route.remoteConnId,
              '/api/database/getExportProgress',
              { jobId: route.remoteJobId },
              chainFromHeaders(headers)
            );
            if (remote) {
              // 同步到本地 job：即使转发暂时失败，客户端也能拿到最近一次快照
              reportExportRows(localJobId, Number(remote.rows) || 0, remote.phase);
              if (remote.status === 'completed') finishExportJob(localJobId, 'completed', { path: remote.path });
              else if (remote.status === 'failed') finishExportJob(localJobId, 'failed', { message: remote.message });
            }
            return remote;
          }
        } catch {
          // 代理配置缺失或转发失败时回落到本地快照
        }
      }
      return getExportProgress(localJobId);
    }

    // /api/database/exportTableDataToSQL
    if (pathname === '/api/database/exportTableDataToSQL') {
      const { id, database, table, options } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');

      return await runTableExport(options, (opts) => databaseService.exportTableDataToSQL(id, database, table, opts));
    }

    // /api/database/exportTableDataToCSV
    if (pathname === '/api/database/exportTableDataToCSV') {
      const { id, database, table, options } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');

      return await runTableExport(options, (opts) => databaseService.exportTableDataToCSV(id, database, table, opts));
    }

    // /api/database/exportTableDataToJSON
    if (pathname === '/api/database/exportTableDataToJSON') {
      const { id, database, table, options } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');

      return await runTableExport(options, (opts) => databaseService.exportTableDataToJSON(id, database, table, opts));
    }

    // /api/database/exportTableDataToExcel
    if (pathname === '/api/database/exportTableDataToExcel') {
      const { id, database, table, options } = body;
      if (!id || !database || !table) throw Error('Missing parameters: id, database, table');

      return await runTableExport(options, (opts) => databaseService.exportTableDataToExcel(id, database, table, opts));
    }

    // /api/database/refreshTableCache（手动全量拉取表列表，忽略预览缓存）
    if (pathname === '/api/database/refreshTableCache') {
      const { id, database } = body;
      if (!id || !database) throw Error('Missing parameters');

      const result = await databaseService.refreshTableCache(id, database);
      return result;
    }

    // /api/database/previewCreateTable（纯计算：目标态 TableSpec -> 建表 DDL 与方言能力）
    if (pathname === '/api/database/previewCreateTable') {
      const { id, database, spec } = body;
      if (!id || !database || !spec) throw Error('Missing parameters');

      const result = await databaseService.previewCreateTable(id, database, spec);
      return result;
    }

    // /api/database/executeCreateTable（执行：后端检测重名后生成并执行建表语句）
    if (pathname === '/api/database/executeCreateTable') {
      const { id, database, spec } = body;
      if (!id || !database || !spec) throw Error('Missing parameters');

      const result = await databaseService.executeCreateTable(id, database, spec);
      return result;
    }

    // /api/database/previewAlterTable（纯计算：目标态 TableSpec -> DDL 语句与变更集）
    if (pathname === '/api/database/previewAlterTable') {
      const { id, database, tableName, spec } = body;
      if (!id || !database || !tableName || !spec) throw Error('Missing parameters');

      const result = await databaseService.previewAlterTable(id, database, tableName, spec);
      return result;
    }

    // /api/database/executeAlterTable（执行：后端重读实时结构生成并执行，所见即所得）
    if (pathname === '/api/database/executeAlterTable') {
      const { id, database, tableName, spec } = body;
      if (!id || !database || !tableName || !spec) throw Error('Missing parameters');

      const result = await databaseService.executeAlterTable(id, database, tableName, spec);
      return result;
    }

    // /api/database/syncTable
    if (pathname === '/api/database/syncTable') {
      const { id, syncConfig } = body;
      if (!id || !syncConfig) throw Error('Missing parameters');

      const result = await databaseService.syncTable(id, syncConfig);
      return result;
    }

    // /api/database/previewCrossDbDiff —— 跨库结构差异（只计算，不执行）
    if (pathname === '/api/database/previewCrossDbDiff') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { source, target, tables, limit } = body;
      if (!source?.connectionId || !source?.database || !target?.connectionId || !target?.database) {
        throw Error('Missing parameters: source, target');
      }
      return await databaseService.previewCrossDbDiff(source, target, { tables, limit });
    }

    // /api/database/executeCrossDbMigration —— 只收表名，语句由后端重新生成
    if (pathname === '/api/database/executeCrossDbMigration') {
      if (!isTrustedLocalRequest(headers)) throw Error('Forbidden origin');
      const { source, target, tables, limit } = body;
      if (!source?.connectionId || !source?.database || !target?.connectionId || !target?.database || !Array.isArray(tables)) {
        throw Error('Missing parameters: source, target, tables');
      }
      return await databaseService.executeCrossDbMigration(source, target, tables, { limit });
    }

    // /api/database/importData：浏览器解析文件后按批提交行数组，服务端按方言 bulkInsert
    if (pathname === '/api/database/importData') {
      const { id, database, table, rows } = body;
      if (!id || !database || !table || !Array.isArray(rows)) throw Error('Missing parameters: id, database, table, rows');
      return await databaseService.importData(id, database, table, rows);
    }

    // /api/database/insertData
    if (pathname === '/api/database/insertData') {
      const { id, database, table, data } = body;
      if (!id || !database || !table || !data) throw Error('Missing parameters');

      // 获取数据库服务实例以使用正确的语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);

      // 文档型（MongoDB）：直接插入文档，不拼 INSERT SQL
      if (dataModelOf(dataSource.options.type as string) === 'document') {
        const result = Array.isArray(data)
          ? await dbService.bulkInsert(dataSource, database, table, data)
          : await dbService.insertDocument(dataSource, database, table, data);
        return { success: true, result };
      }

      // 获取表的列信息，用于过滤自增字段
      const columns = await dbService.getColumns(dataSource, database, table);

      const sql = generateInsertSQL(dataSource.options.type as string, table, data, dbService, columns, database);
      const result = await databaseService.executeQuery(id, sql, database);
      return { sql, result };
    }

    // /api/database/updateData
    if (pathname === '/api/database/updateData') {
      const { id, database, table, data, where, docId } = body;
      if (!id || !database || !table || !data) throw Error('Missing parameters');

      // 获取数据库服务实例以使用正确的语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);

      // 文档型（MongoDB）：按 _id 更新，不拼 UPDATE SQL
      if (dataModelOf(dataSource.options.type as string) === 'document') {
        if (!docId) throw Error('Missing parameters: docId');
        await dbService.updateDocument(dataSource, database, table, docId, data);
        return { success: true };
      }
      if (!where) throw Error('Missing parameters');

      // 取列类型：Oracle 的日期列必须显式 TO_DATE/TO_TIMESTAMP，否则字符串字面量会报 ORA-01861。
      const columnTypes = dataSource.options.type === 'oracle'
        ? await getColumnTypeMap(dbService, dataSource, database, table)
        : undefined;
      const sql = generateUpdateSQL(dataSource.options.type as string, table, data, where, dbService, database, columnTypes);
      const result = await databaseService.executeQuery(id, sql, database);
      return { sql, result };
    }

    // /api/database/deleteData
    if (pathname === '/api/database/deleteData') {
      const { id, database, table, where, docId } = body;
      if (!id || !database || !table) throw Error('Missing parameters');

      // 获取数据库服务实例以使用正确的语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);

      // 文档型（MongoDB）：按 _id 删除，不拼 DELETE SQL
      if (dataModelOf(dataSource.options.type as string) === 'document') {
        if (!docId) throw Error('Missing parameters: docId');
        await dbService.deleteDocument(dataSource, database, table, docId);
        return { success: true };
      }
      if (!where) throw Error('Missing parameters');

      const columnTypes = dataSource.options.type === 'oracle'
        ? await getColumnTypeMap(dbService, dataSource, database, table)
        : undefined;
      const sql = generateDeleteSQL(dataSource.options.type as string, table, where, dbService, database, columnTypes);
      const result = await databaseService.executeQuery(id, sql, database);
      return { success: true, sql, result };
    }

    // /api/database/truncateTable/:id/:database/:table
    if (pathname.startsWith('/api/database/truncateTable/')) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length < 5) throw Error('Invalid URL format');
      const id = parts[3];
      const database = parts[4];
      const table = parts[5];
      if (!id || !database || !table) throw Error('Missing parameters');

      // 获取数据库服务实例以使用正确的语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);

      // 文档型（MongoDB）：deleteMany({})，无 TRUNCATE 语法
      if (dataModelOf(dataSource.options.type as string) === 'document') {
        const deleted = await dbService.truncateCollection(dataSource, database, table);
        return { success: true, deleted };
      }

      // 使用数据库服务生成正确的TRUNCATE语法
      const sql = `TRUNCATE TABLE ${dbService['quoteIdentifier'](table)}`;
      const result = await databaseService.executeQuery(id, sql, database);
      return { success: true, sql, result };
    }

    // /api/database/dropTable/:id/:database/:table
    if (pathname.startsWith('/api/database/dropTable/')) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length < 5) throw Error('Invalid URL format');
      const id = parts[3];
      const database = parts[4];
      const table = parts[5];
      if (!id || !database || !table) throw Error('Missing parameters');

      // 获取数据库服务实例以使用正确的语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);

      // 文档型（MongoDB）：collection.drop()，无 DROP TABLE 语法
      if (dataModelOf(dataSource.options.type as string) === 'document') {
        await dbService.dropTable(dataSource, database, table);
        return { success: true };
      }

      // 使用数据库服务生成正确的DROP语法
      const sql = `DROP TABLE ${dbService['quoteIdentifier'](table)}`;
      const result = await databaseService.executeQuery(id, sql, database);
      return { success: true, sql, result };
    }

    // /api/database/getViews
    if (pathname === '/api/database/getViews') {
      const { id, database } = body;
      if (!id || !database) throw Error('Missing parameters: id, database');

      const result = await databaseService.getViews(id, database);
      return result;
    }

    // /api/database/getViewDefinition
    if (pathname === '/api/database/getViewDefinition') {
      const { id, database, viewName } = body;
      if (!id || !database || !viewName) throw Error('Missing parameters: id, database, viewName');

      const result = await databaseService.getViewDefinition(id, database, viewName);
      return result;
    }

    // /api/database/createView
    if (pathname === '/api/database/createView') {
      const { id, database, viewName, definition } = body;
      if (!id || !database || !viewName || !definition) throw Error('Missing parameters: id, database, viewName, definition');

      // 使用数据库服务生成正确的CREATE VIEW语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);
      // 防御：若传入的已是完整 CREATE VIEW 语句（SQLite/Oracle 的 getViewDefinition 形态），
      // 直接执行，避免拼成 `CREATE VIEW v AS CREATE VIEW v AS ...`
      const def = String(definition).trim();
      const isFullCreate = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:ALGORITHM\s*=\s*\w+\s+)?VIEW\s/is.test(def);
      const sql = isFullCreate ? def : `CREATE VIEW ${dbService['quoteIdentifier'](viewName)} AS ${def}`;
      const result = await databaseService.executeQuery(id, sql, database);
      return { success: true, sql, result };
    }

    // /api/database/dropView
    if (pathname === '/api/database/dropView') {
      const { id, database, viewName } = body;
      if (!id || !database || !viewName) throw Error('Missing parameters: id, database, viewName');

      // 使用数据库服务生成正确的DROP VIEW语法
      const dataSource = await databaseService['connectionService'].getActiveConnection(id, database);
      const dbService = databaseService['getDatabaseService'](dataSource.options.type as string);
      const sql = `DROP VIEW ${dbService['quoteIdentifier'](viewName)}`;
      const result = await databaseService.executeQuery(id, sql, database);
      return { success: true, sql, result };
    }

    // /api/database/getProcedures
    if (pathname === '/api/database/getProcedures') {
      const { id, database } = body;
      if (!id || !database) throw Error('Missing parameters: id, database');

      const result = await databaseService.getProcedures(id, database);
      return result;
    }

    // /api/database/getProcedureDefinition
    if (pathname === '/api/database/getProcedureDefinition') {
      const { id, database, procedureName } = body;
      if (!id || !database || !procedureName) throw Error('Missing parameters: id, database, procedureName');

      const result = await databaseService.getProcedureDefinition(id, database, procedureName);
      return result;
    }

    throw Error('API endpoint not found');
  }
  catch (error: any) {
    if (error?.detail) error.message += ' ' + error.detail;
    throw error;
  }
}

// 工具函数
function convertToCSV(data: any[]): string {
  if (!data || data.length === 0) {
    return '';
  }

  const headers = Object.keys(data[0]);
  const csvHeaders = headers.join(',');

  const csvRows = data.map(row => {
    return headers.map(header => {
      const value = row[header];
      // 处理包含逗号、引号、换行符的值
      if (typeof value === 'string' && (value.includes(',') || value.includes('"') || value.includes('\n'))) {
        return `"${value.replace(/"/g, '""')}"`;
      }
      return value || '';
    }).join(',');
  });

  return [csvHeaders, ...csvRows].join('\n');
}


/**
 * 表名引用：Oracle 的 database 参数是 schema 名，DML 必须限定 SCHEMA.TABLE，
 * 否则会落到登录账号（SYSTEM）自己的 schema 报 ORA-00942。其它方言沿用 quoteIdentifier。
 */
function sqlTableRef(dbType: string, tableName: string, dbService: any, database?: string): string {
  if ((dbType || '').toLowerCase() === 'oracle' && database && typeof dbService.qualifyTable === 'function') {
    return dbService.qualifyTable(tableName, database);
  }
  return dbService.quoteIdentifier(tableName);
}

/** 列名大小写不敏感地取类型（Oracle 数据字典返回小写，调用方可能传大写） */
function columnTypeOf(types: Record<string, string> | undefined, key: string): string | undefined {
  if (!types) return undefined;
  if (types[key] !== undefined) return types[key];
  const lower = String(key).toLowerCase();
  for (const name of Object.keys(types)) {
    if (name.toLowerCase() === lower) return types[name];
  }
  return undefined;
}

export function generateInsertSQL(dbType: string, tableName: string, data: any, dbService: any, columns?: any[], database?: string): string {
  // 如果提供了列信息，过滤掉自增字段
  let filteredData = data;
  if (columns && columns.length > 0) {
    filteredData = {};
    Object.keys(data).forEach(key => {
      const column = columns.find((col: any) => col.name === key);
      // 如果列存在且不是自增字段，则包含在 INSERT 语句中
      if (!column || !column.isAutoIncrement) {
        filteredData[key] = data[key];
      }
    });
  }

  const columnNames = Object.keys(filteredData);
  const values = Object.values(filteredData);
  const columnTypes: Record<string, string> = {};
  for (const col of columns || []) columnTypes[col.name] = col.type;

  const quotedColumns = columnNames.map(col => dbService.quoteIdentifier(col)).join(', ');
  const quotedValues = columnNames.map((col, i) => formatValue(dbType, values[i], columnTypeOf(columnTypes, col))).join(', ');

  return `INSERT INTO ${sqlTableRef(dbType, tableName, dbService, database)} (${quotedColumns}) VALUES (${quotedValues});`;
}

export function generateUpdateSQL(dbType: string, tableName: string, data: any, where: any, dbService: any, database?: string, columnTypes?: Record<string, string>): string {
  const setClause = Object.entries(data)
    .map(([key, value]) => `${dbService.quoteIdentifier(key)} = ${formatValue(dbType, value, columnTypeOf(columnTypes, key))}`)
    .join(', ');

  const whereClause = Object.entries(where)
    .map(([key, value]) => {
      if (value === null || value === undefined) {
        return `${dbService.quoteIdentifier(key)} IS NULL`;
      }
      return `${dbService.quoteIdentifier(key)} = ${formatValue(dbType, value, columnTypeOf(columnTypes, key))}`;
    })
    .join(' AND ');

  // ClickHouse 的 MergeTree 不支持标准 UPDATE；必须用 ALTER TABLE ... UPDATE（DELETE 同理）。
  // mutation 默认是异步的，加 mutations_sync=1 等待完成，避免 UI 立即刷新仍读到旧值。
  const tableRef = sqlTableRef(dbType, tableName, dbService, database);
  if (dbType === 'clickhouse') {
    return `ALTER TABLE ${tableRef} UPDATE ${setClause} WHERE ${whereClause} SETTINGS mutations_sync = 1;`;
  }
  return `UPDATE ${tableRef} SET ${setClause} WHERE ${whereClause};`;
}

export function generateDeleteSQL(dbType: string, tableName: string, where: any, dbService: any, database?: string, columnTypes?: Record<string, string>): string {
  const whereClause = Object.entries(where)
    .map(([key, value]) => {
      if (value === null || value === undefined) {
        return `${dbService.quoteIdentifier(key)} IS NULL`;
      }
      return `${dbService.quoteIdentifier(key)} = ${formatValue(dbType, value, columnTypeOf(columnTypes, key))}`;
    })
    .join(' AND ');

  const tableRef = sqlTableRef(dbType, tableName, dbService, database);
  if (dbType === 'clickhouse') {
    return `ALTER TABLE ${tableRef} DELETE WHERE ${whereClause} SETTINGS mutations_sync = 1;`;
  }
  return `DELETE FROM ${tableRef} WHERE ${whereClause};`;
}

/**
 * Oracle DATE/TIMESTAMP 列类型识别。
 * getColumns 返回的 type 形如 `DATE(7)` / `TIMESTAMP(6)` / `TIMESTAMP(9) WITH TIME ZONE`。
 * 只有确认是日期列才做 TO_DATE/TO_TIMESTAMP 转换，避免把 VARCHAR 中恰好长得像日期的
 * 字符串误转成日期（Oracle 再隐式转回 VARCHAR 会按 NLS_DATE_FORMAT 改写成 `26-JUN-24`）。
 */
function isOracleDateTimeType(type?: string): boolean {
  if (!type) return false;
  return /^\s*(DATE|TIMESTAMP)\b/i.test(String(type));
}

/**
 * Oracle 日期字面量：必须显式带格式掩码。
 * 直接写 `'2024-06-26 15:37:00'` 会按默认 NLS_DATE_FORMAT(DD-MON-RR) 解析并报 ORA-01861。
 * 支持前端/驱动回传的 `YYYY-MM-DD[ T]HH:mm:ss[.fff][Z]` 形式；解析不了就退回普通字符串，
 * 保持原有报错语义，不静默改数据。
 */
function oracleDateLiteral(value: string, type?: string): string {
  const s = String(value).trim();
  const escaped = s.replace(/'/g, "''");
  const m = escaped.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2})(\.\d{1,9})?)?Z?$/);
  if (!m) return `'${escaped}'`;
  const [, date, time, frac] = m;
  const literal = time ? `${date} ${time}${frac || ''}` : date;
  const fmt = frac ? 'YYYY-MM-DD HH24:MI:SS.FF' : time ? 'YYYY-MM-DD HH24:MI:SS' : 'YYYY-MM-DD';
  const fn = /^\s*TIMESTAMP\b/i.test(type || '') ? 'TO_TIMESTAMP' : 'TO_DATE';
  return `${fn}('${literal}', '${fmt}')`;
}

/** 列类型缓存：批量提交逐行调用，避免每行都回查一次数据字典。 */
const columnTypeCache = new Map<string, { types: Record<string, string>; ts: number }>();
const COLUMN_TYPE_CACHE_TTL = 60_000;

async function getColumnTypeMap(dbService: any, dataSource: any, database: string, table: string): Promise<Record<string, string>> {
  const key = `${dataSource.options.type}::${database}::${table}`;
  const hit = columnTypeCache.get(key);
  if (hit && Date.now() - hit.ts < COLUMN_TYPE_CACHE_TTL) return hit.types;
  const columns = await dbService.getColumns(dataSource, database, table);
  const types: Record<string, string> = {};
  for (const col of columns || []) types[col.name] = col.type;
  columnTypeCache.set(key, { types, ts: Date.now() });
  return types;
}

export function formatValue(dbType: string, value: any, columnType?: string): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (value instanceof Date) {
    if (dbType === 'oracle') {
      // Date 对象一定是日期，无需列类型；用本地时间分量，与 oracle.service.ts 导出一致。
      const pad = (n: number) => String(n).padStart(2, '0');
      const ts = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
      return `TO_TIMESTAMP('${ts}', 'YYYY-MM-DD HH24:MI:SS')`;
    }
    if (dbType === 'postgres' || dbType === 'postgresql') {
      return `'${value.toISOString()}'`;
    } else if (dbType === 'sqlite') {
      return `'${value.toISOString()}'`;
    } else if (dbType === 'mssql') {
      return `'${value.toISOString()}'`;
    } else {
      return `'${value.toISOString().slice(0, 19).replace('T', ' ')}'`;
    }
  }

  // 数组或对象类型需要 JSON 序列化
  if (typeof value === 'object' && value !== null) {
    try {
      const jsonStr = JSON.stringify(value);
      return `'${jsonStr.replace(/'/g, "''")}'`;
    } catch (e) {
      // 序列化失败时，作为普通字符串处理
      return `'${String(value).replace(/'/g, "''")}'`;
    }
  }

  // Oracle 日期列：显式 TO_DATE/TO_TIMESTAMP，杜绝 ORA-01861。
  if (dbType === 'oracle' && isOracleDateTimeType(columnType) && typeof value === 'string') {
    return oracleDateLiteral(value, columnType);
  }

  // 处理字符串（包括空字符串 ''）
  return `'${String(value).replace(/'/g, "''")}'`;
}

function isNumberType(type: string): boolean {
  return ['int', 'bigint', 'tinyint', 'smallint', 'mediumint'].includes(type);
}