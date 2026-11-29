/**
 * 复用导出中状态：发起导出时生成 jobId，后台轮询服务端批次进度并计时，
 * 让「正在导出中」对用户可见。进度查询失败不影响导出本身。
 */
import { onScopeDispose, ref } from 'vue';
import type { Ref } from 'vue';
import { DatabaseService } from '@/service/database';

export interface ExportTask {
  exporting: Ref<boolean>;
  processedRows: Ref<number>;
  elapsedSeconds: Ref<number>;
  phase: Ref<string>;
  run: <T>(execute: (options: { jobId: string }) => Promise<T>) => Promise<T>;
}

export function useExportTask(): ExportTask {
  const databaseService = new DatabaseService();
  const exporting = ref(false);
  const processedRows = ref(0);
  const elapsedSeconds = ref(0);
  const phase = ref('scanning');

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let clockTimer: ReturnType<typeof setInterval> | null = null;
  let startedAt = 0;
  /** 导出期间重复触发时复用同一个任务，避免两套定时器互相清掉 */
  let inFlight: Promise<unknown> | null = null;

  function stopTimers() {
    if (pollTimer) clearInterval(pollTimer);
    if (clockTimer) clearInterval(clockTimer);
    pollTimer = null;
    clockTimer = null;
  }

  async function poll(jobId: string) {
    try {
      const resp: any = await databaseService.getExportProgress(jobId);
      const info = resp?.data;
      if (!info) return;
      processedRows.value = Number(info.rows) || 0;
      if (info.phase) phase.value = info.phase;
    } catch {
      // 进度查询失败只影响提示精度，不影响导出结果
    }
  }

  function run<T>(execute: (options: { jobId: string }) => Promise<T>): Promise<T> {
    if (inFlight) return inFlight as Promise<T>;

    const task = (async (): Promise<T> => {
      const jobId = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      processedRows.value = 0;
      elapsedSeconds.value = 0;
      phase.value = 'scanning';
      exporting.value = true;
      startedAt = Date.now();

      pollTimer = setInterval(() => { void poll(jobId); }, 600);
      clockTimer = setInterval(() => {
        elapsedSeconds.value = Math.floor((Date.now() - startedAt) / 1000);
      }, 500);

      try {
        const result = await execute({ jobId });
        await poll(jobId);
        return result;
      } finally {
        exporting.value = false;
        stopTimers();
      }
    })();

    inFlight = task;
    // 两个回调都提供，避免导出失败时 then 产生未处理的 rejection
    task.then(() => { inFlight = null; }, () => { inFlight = null; });
    return task;
  }

  onScopeDispose(() => {
    stopTimers();
    inFlight = null;
  });

  return { exporting, processedRows, elapsedSeconds, phase, run };
}
