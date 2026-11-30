/**
 * Electron 文件系统桥接：目录选择 / 在文件管理器中显示
 * 仅在 Electron 环境（preload 暴露 window.electronAPI.files）下可用。
 */

/** 弹出目录选择框；返回所选绝对路径，用户取消或非 Electron 环境返回 null */
export async function electronPickSaveFolder(defaultPath?: string): Promise<string | null> {
  const electronAPI = (window as any).electronAPI;
  if (!electronAPI?.files?.pickFolder) return null;
  try {
    return (await electronAPI.files.pickFolder(defaultPath)) ?? null;
  } catch {
    return null;
  }
}

/** 在 Finder / 资源管理器中显示并选中文件；返回是否成功触发 */
export function electronShowItemInFolder(filePath: string): boolean {
  const electronAPI = (window as any).electronAPI;
  if (!electronAPI?.files?.showItemInFolder || !filePath) return false;
  try {
    electronAPI.files.showItemInFolder(filePath);
    return true;
  } catch {
    return false;
  }
}
