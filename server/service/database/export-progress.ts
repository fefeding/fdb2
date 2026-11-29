/**
 * 导出任务进度注册表。
 *
 * 导出接口沿用原有「一次请求返回文件路径」的同步契约，客户端在 options 中带 jobId，
 * 轮询 /api/database/getExportProgress 获取批次进度。这里的状态只存活于当前进程，
 * 任务结束后保留一小段时间供客户端拿到终态。
 */

export type ExportJobStatus = 'running' | 'completed' | 'failed';

export interface ExportProgressInfo {
  jobId: string;
  status: ExportJobStatus;
  /** 已扫描的实际行数（按每批返回的行数累加，不是 OFFSET 的近似值） */
  rows: number;
  /** scanning / writing / done / error */
  phase: string;
  message?: string;
  path?: string;
  startedAt: number;
  updatedAt: number;
}

/** 本地 jobId → 远程代理任务，用于把进度轮询转发到真正执行导出的远程服务。 */
interface ExportJobRoute {
  proxyConnId: string;
  remoteConnId: string;
  remoteJobId: string;
  createdAt: number;
}

const jobs = new Map<string, ExportProgressInfo>();
const routes = new Map<string, ExportJobRoute>();
const JOB_TTL_MS = 30 * 60 * 1000;
const MAX_JOBS = 200;

function pruneExpired(now: number): void {
  for (const [id, job] of jobs) {
    if (now - job.updatedAt > JOB_TTL_MS) jobs.delete(id);
  }
  for (const [id, route] of routes) {
    if (now - route.createdAt > JOB_TTL_MS || !jobs.has(id)) routes.delete(id);
  }
  if (jobs.size > MAX_JOBS) {
    const sorted = [...jobs.values()].sort((a, b) => a.updatedAt - b.updatedAt);
    for (const job of sorted.slice(0, jobs.size - MAX_JOBS)) {
      jobs.delete(job.jobId);
      routes.delete(job.jobId);
    }
  }
}

export function startExportJob(jobId?: string): void {
  if (!jobId) return;
  const now = Date.now();
  pruneExpired(now);
  jobs.set(jobId, { jobId, status: 'running', rows: 0, phase: 'scanning', startedAt: now, updatedAt: now });
}

/** 方言每处理完一批数据调用一次；jobId 为空时是普通调用，不产生任何开销。 */
export function reportExportRows(jobId: string | undefined, rows: number, phase = 'scanning'): void {
  if (!jobId) return;
  const job = jobs.get(jobId);
  if (!job || job.status !== 'running') return;
  job.rows = Math.max(job.rows, rows);
  if (phase) job.phase = phase;
  job.updatedAt = Date.now();
}

/** 按本批实际返回行数累加，避免用 OFFSET 推算导致最后一批行数虚高。 */
export function addExportRows(jobId: string | undefined, delta: number, phase = 'scanning'): void {
  if (!jobId || delta <= 0) return;
  const job = jobs.get(jobId);
  if (!job || job.status !== 'running') return;
  job.rows += delta;
  if (phase) job.phase = phase;
  job.updatedAt = Date.now();
}

export function finishExportJob(
  jobId: string | undefined,
  status: 'completed' | 'failed',
  extra?: { path?: string; message?: string }
): void {
  if (!jobId) return;
  const job = jobs.get(jobId);
  if (!job) return;
  job.status = status;
  job.phase = status === 'completed' ? 'done' : 'error';
  if (extra?.path) job.path = extra.path;
  if (extra?.message) job.message = extra.message;
  job.updatedAt = Date.now();
}

export function getExportProgress(jobId?: string): ExportProgressInfo | null {
  if (!jobId) return null;
  pruneExpired(Date.now());
  return jobs.get(jobId) || null;
}

export function linkExportJob(localJobId: string, route: Omit<ExportJobRoute, 'createdAt'>): void {
  routes.set(localJobId, { ...route, createdAt: Date.now() });
}

export function getExportJobRoute(localJobId?: string): ExportJobRoute | null {
  if (!localJobId) return null;
  return routes.get(localJobId) || null;
}
