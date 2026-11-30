import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const req = createRequire(import.meta.url);

const handlers = new Map<string, (...args: any[]) => any>();
const updaterEvents = new Map<string, (...args: any[]) => any>();
const mockState = {
  isPackaged: true,
  windows: [] as any[]
};
const checkForUpdatesMock = vi.fn(async () => {});

const autoUpdaterStub = {
  on: (event: string, handler: (...args: any[]) => any) => {
    updaterEvents.set(event, handler);
  },
  checkForUpdates: checkForUpdatesMock,
  autoDownload: true,
  autoInstallOnAppQuit: true
};

function stubCjsModule(name: string, exports: any) {
  const filename = req.resolve(name);
  req.cache[filename] = { id: filename, filename, loaded: true, exports } as any;
}

stubCjsModule('electron', {
  get app() {
    return {
      get isPackaged() {
        return mockState.isPackaged;
      }
    };
  },
  BrowserWindow: { getAllWindows: () => mockState.windows },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) => {
      handlers.set(channel, handler);
    }
  }
});
stubCjsModule('electron-updater', { autoUpdater: autoUpdaterStub });

const updater = req('../../electron/updater.js');

function makeWindow(destroyed = false) {
  return { isDestroyed: () => destroyed, webContents: { send: vi.fn() } };
}

describe('Electron 自动更新', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    handlers.clear();
    updaterEvents.clear();
    checkForUpdatesMock.mockClear();
    mockState.isPackaged = true;
    mockState.windows = [];
    autoUpdaterStub.autoDownload = true;
    autoUpdaterStub.autoInstallOnAppQuit = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('开发模式与未打包环境直接跳过初始化', () => {
    updater.initAutoUpdater({ isDev: true });
    expect(handlers.size).toBe(0);

    mockState.isPackaged = false;
    updater.initAutoUpdater({});
    expect(handlers.size).toBe(0);
  });

  it('打包环境关闭自动下载/安装并注册 IPC 通道', () => {
    updater.initAutoUpdater({});
    expect(autoUpdaterStub.autoDownload).toBe(false);
    expect(autoUpdaterStub.autoInstallOnAppQuit).toBe(false);
    expect([...handlers.keys()]).toEqual(['update:check', 'update:status']);
  });

  it('发现新版本时只广播给未销毁窗口，状态映射去掉多余字段', () => {
    const alive = makeWindow();
    const destroyed = makeWindow(true);
    mockState.windows = [alive, destroyed];
    updater.initAutoUpdater({});

    updaterEvents.get('update-available')!({ version: '1.2.3', releaseDate: '2026-01-01', releaseNotes: 'notes' });

    expect(alive.webContents.send).toHaveBeenCalledWith('update:event', {
      event: 'available',
      data: { version: '1.2.3', releaseDate: '2026-01-01', releaseNotes: 'notes' }
    });
    expect(destroyed.webContents.send).not.toHaveBeenCalled();
    expect(handlers.get('update:status')!()).toEqual({
      updateAvailable: { version: '1.2.3', releaseDate: '2026-01-01' }
    });
  });

  it('已是最新版本时清空状态，更新错误被静默忽略', () => {
    updater.initAutoUpdater({});
    updaterEvents.get('update-available')!({ version: '1.2.3', releaseDate: '2026-01-01' });
    updaterEvents.get('update-not-available')!({ version: '1.2.3' });

    expect(handlers.get('update:status')!()).toEqual({ updateAvailable: null });
    expect(() => updaterEvents.get('error')!(new Error('boom'))).not.toThrow();
  });

  it('检查更新异常被吞掉，定时器延迟 3 秒触发', async () => {
    checkForUpdatesMock.mockRejectedValueOnce(new Error('offline'));
    updater.initAutoUpdater({});

    vi.advanceTimersByTime(3000);
    await vi.waitFor(() => expect(checkForUpdatesMock).toHaveBeenCalledTimes(1));
    await expect(updater.checkForUpdates()).resolves.toBeUndefined();
  });
});
