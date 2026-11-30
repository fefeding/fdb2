/**
 * 文本文件保存工具。
 *
 * 桌面端（浏览器）用 Blob + <a download> 直接下载；
 * VSCode webview 里 <a download> 不会落盘（沙箱吞掉），
 * 统一交给宿主：saveFile → showSaveDialog + workspace.fs 写文件。
 */
import { getVSCodeBridge, isVSCodeEnvironment } from '@/platform/vscode/bridge';
import { request } from '@/service/base';

let seq = 0;

export interface SaveResult {
  /** 落盘路径/文件名；浏览器只返回文件名，宿主侧可返回完整路径 */
  path?: string;
  /** 用户在保存对话框里取消了 */
  cancelled?: boolean;
}

/**
 * 保存文本内容为文件。
 * @param filename 建议文件名（含扩展名）
 * @param content  文本内容
 * @param filters  保存对话框的扩展名过滤，如 { SQL: ['sql'] }
 */
export async function saveTextFile(
  filename: string,
  content: string,
  filters?: Record<string, string[]>
): Promise<SaveResult> {
  if (isVSCodeEnvironment()) {
    return saveViaHost(filename, content, filters);
  }
  downloadInBrowser(filename, content);
  return {};
}

export interface ExportSaveTarget {
  /** File System Access API 返回的句柄 */
  handle?: any;
  /** 浏览器不支持保存对话框时，退回 <a download> */
  useDownload?: boolean;
}

/**
 * 浏览器端在用户点击导出时弹出保存位置（showSaveFilePicker 必须有用户手势）。
 * 用户取消返回 null；不支持保存对话框时返回下载标记，不阻断导出。
 */
export async function pickExportSaveTarget(suggestedName: string): Promise<ExportSaveTarget | null> {
  const picker = (window as any)?.showSaveFilePicker;
  if (typeof picker !== 'function') return { useDownload: true };
  try {
    return { handle: await picker({ suggestedName }) };
  } catch (error: any) {
    if (error?.name === 'AbortError') return null;
    return { useDownload: true };
  }
}

/** 导出完成后，把服务端生成的文件写入用户选择的位置。 */
export async function writeExportFile(target: ExportSaveTarget, filePath: string): Promise<SaveResult> {
  const resp = await request<{ ret: number; msg: string; data: { filename: string; data: string } }>(
    '/api/database/readExportFile',
    { path: filePath }
  );
  if (resp.ret !== 0) throw new Error(resp.msg || '读取导出文件失败');

  const filename = resp.data?.filename || decodeURIComponent(filePath.split(/[\\/]/).pop() || 'export');
  const blob = new Blob([base64ToBytes(resp.data?.data || '')], { type: mimeTypeOf(filename) });

  if (!target.handle) {
    downloadBlobInBrowser(filename, blob);
    await removeTempExport(filePath);
    return {};
  }

  const writable = await target.handle.createWritable();
  await writable.write(blob);
  await writable.close();
  await removeTempExport(filePath);
  // 浏览器不暴露完整磁盘路径，只能回传文件名
  return { path: target.handle.name || filename };
}

/** 另存为成功后删除服务端的中间文件，避免 exports 目录持续堆积 */
async function removeTempExport(filePath: string): Promise<void> {
  try {
    await request('/api/database/deleteExportFile', { path: filePath });
  } catch (error) {
    console.warn('清理临时导出文件失败:', error);
  }
}

function base64ToBytes(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer as ArrayBuffer;
}

function mimeTypeOf(filename: string): string {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  const types: Record<string, string> = {
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    csv: 'text/csv;charset=utf-8',
    json: 'application/json;charset=utf-8',
    sql: 'text/plain;charset=utf-8'
  };
  return types[ext] || 'application/octet-stream';
}

function downloadInBrowser(filename: string, content: string) {
  downloadBlobInBrowser(filename, new Blob([content], { type: 'text/plain;charset=utf-8' }));
}

function downloadBlobInBrowser(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立即 revoke 在部分浏览器上会中断下载，延后一拍
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 走宿主保存：saveFile → saveFileResult（按 id 配对）。
 *
 * 直接挂一次性 window 监听而不用 bridge.onMessage：
 * 后者只加不移，反复保存会累积无效的监听器。
 * 同样不做 origin 过滤（与 bridge.onMessage 保持一致）。
 */
function saveViaHost(
  filename: string,
  content: string,
  filters?: Record<string, string[]>
): Promise<SaveResult> {
  const bridge = getVSCodeBridge();
  const id = ++seq;

  return new Promise<SaveResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', handler);
      reject(new Error('保存文件超时'));
    }, 120_000);

    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || msg.command !== 'saveFileResult' || msg.id !== id) return;
      window.removeEventListener('message', handler);
      clearTimeout(timer);

      const data = msg.data || {};
      if (data.error) {
        reject(new Error(data.error));
      } else {
        resolve({ path: data.path || undefined, cancelled: !!data.cancelled });
      }
    };

    window.addEventListener('message', handler);
    bridge.postMessage({ command: 'saveFile', id, data: { filename, content, filters } });
  });
}
