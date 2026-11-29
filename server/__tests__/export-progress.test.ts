import { describe, expect, it } from 'vitest';
import {
  startExportJob,
  reportExportRows,
  addExportRows,
  finishExportJob,
  getExportProgress,
  linkExportJob,
  getExportJobRoute
} from '../service/database/export-progress';
import { handleDatabaseRoutes } from '../index';

describe('导出进度注册表', () => {
  it('按每批实际行数累计，最后一批不足 batchSize 时不虚高', () => {
    const jobId = 'test_partial_batch';
    startExportJob(jobId);
    addExportRows(jobId, 10000);
    addExportRows(jobId, 1);
    expect(getExportProgress(jobId)?.rows).toBe(10001);
  });

  it('绝对上报取最大值，并记录完成/失败终态', () => {
    const jobId = 'test_terminal_state';
    startExportJob(jobId);
    reportExportRows(jobId, 5, 'writing');
    reportExportRows(jobId, 3, 'writing');
    expect(getExportProgress(jobId)).toMatchObject({ rows: 5, phase: 'writing', status: 'running' });

    finishExportJob(jobId, 'completed', { path: '/tmp/export.xlsx' });
    expect(getExportProgress(jobId)).toMatchObject({ status: 'completed', phase: 'done', path: '/tmp/export.xlsx' });

    const failedId = 'test_failed_state';
    startExportJob(failedId);
    finishExportJob(failedId, 'failed', { message: 'boom' });
    expect(getExportProgress(failedId)).toMatchObject({ status: 'failed', phase: 'error', message: 'boom' });
  });

  it('远程代理任务可被本地检索并转发轮询', () => {
    const jobId = 'test_proxy_route';
    startExportJob(jobId);
    linkExportJob(jobId, {
      proxyConnId: 'proxy-1',
      remoteConnId: 'remote-1',
      remoteJobId: `proxy-1::${jobId}`
    });
    expect(getExportJobRoute(jobId)).toMatchObject({
      proxyConnId: 'proxy-1',
      remoteConnId: 'remote-1',
      remoteJobId: `proxy-1::${jobId}`
    });
    expect(getExportJobRoute('missing')).toBeNull();
  });

  it('代理配置缺失时轮询回落到本地快照', async () => {
    const jobId = 'test_proxy_fallback';
    startExportJob(jobId);
    reportExportRows(jobId, 7, 'scanning');
    linkExportJob(jobId, {
      proxyConnId: 'missing-proxy',
      remoteConnId: 'remote-1',
      remoteJobId: `missing-proxy::${jobId}`
    });

    const snapshot: any = await handleDatabaseRoutes('/api/database/getExportProgress', { jobId });
    expect(snapshot).toMatchObject({ status: 'running', rows: 7 });
  });

  it('getExportProgress 路由返回快照', async () => {
    const jobId = 'test_progress_route';
    startExportJob(jobId);
    reportExportRows(jobId, 42, 'scanning');

    const running: any = await handleDatabaseRoutes('/api/database/getExportProgress', { jobId });
    expect(running).toMatchObject({ status: 'running', rows: 42, phase: 'scanning' });

    finishExportJob(jobId, 'completed', { path: '/tmp/out.csv' });
    const done: any = await handleDatabaseRoutes('/api/database/getExportProgress', { jobId });
    expect(done).toMatchObject({ status: 'completed', rows: 42, path: '/tmp/out.csv' });
  });
});
