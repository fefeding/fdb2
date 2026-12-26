import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({
  availableCommands: [] as string[],
  executeCommand: vi.fn(async (_id: string, ..._args: any[]) => undefined),
  writeText: vi.fn(async (_text: string) => undefined),
  showErrorMessage: vi.fn((..._args: any[]) => undefined),
  showInformationMessage: vi.fn((..._args: any[]) => undefined),
}));

vi.mock(
  'vscode',
  () => ({
    version: '1.105.0',
    env: {
      appName: 'Visual Studio Code',
      appHost: 'desktop',
      clipboard: { writeText: mocks.writeText },
    },
    extensions: {
      all: [{ id: 'github.copilot-chat', isActive: true }],
    },
    commands: {
      getCommands: async () => mocks.availableCommands,
      executeCommand: mocks.executeCommand,
    },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    window: {
      showErrorMessage: mocks.showErrorMessage,
      showInformationMessage: mocks.showInformationMessage,
    },
  }),
  { virtual: true }
);

import { ChatContextBridge } from '../../packages/vscode/src/service/ChatContextBridge';
import type { BuiltChatContext } from '../../packages/vscode/src/service/chat-prompt';

const context: BuiltChatContext = {
  name: 'db_account.users',
  title: 'db_account.users',
  text: '# fdb2 数据库上下文\n\n## 表：users\n',
  refs: [{ connectionId: 'c1', database: 'db_account', table: 'users' }],
  toolHint: 'dbtool_attached',
};

describe('ChatContextBridge 宿主命令注入', () => {
  beforeEach(() => {
    mocks.executeCommand.mockClear();
    mocks.showErrorMessage.mockClear();
    mocks.writeText.mockClear();
    mocks.availableCommands = [
      'workbench.view.chat',
      'workbench.action.chat.open',
      'workbench.action.chat.attachFile',
    ];
  });

  it('原生 VSCode 1.105+ 只挂一个按当前引用命名的 chip，不挂通用工具引用', async () => {
    const bridge = new ChatContextBridge();
    const ok = await bridge.attachToChat(context, { nativeTools: true });
    expect(ok).toBe(true);
    expect(mocks.showErrorMessage).not.toHaveBeenCalled();
    const call = mocks.executeCommand.mock.calls.find(([id]) => id === 'workbench.action.chat.open');
    expect(call).toBeTruthy();
    expect(call![1]).toMatchObject({ query: ' ', isPartialQuery: true });
    expect(call![1].toolIds).toBeUndefined();
    const attachFiles = call![1].attachFiles;
    expect(attachFiles).toHaveLength(1);
    expect(path.basename(attachFiles[0].fsPath)).toContain('fdb2-ref-db_account.users-');
    expect(fs.readFileSync(attachFiles[0].fsPath, 'utf8')).toContain('## 表：users');
    // 首次打开聊天视图后幂等补挂，避免 widget 初始化时丢掉 attachFiles
    expect(mocks.executeCommand).toHaveBeenCalledWith(
      'workbench.action.chat.attachFile',
      attachFiles[0]
    );
    // 重复添加同一引用复用同一个文件，不会再生成第二个 chip
    mocks.executeCommand.mockClear();
    await bridge.attachToChat(context, { nativeTools: true });
    const second = mocks.executeCommand.mock.calls.find(([id]) => id === 'workbench.action.chat.open');
    expect(second![1].attachFiles[0].fsPath).toBe(attachFiles[0].fsPath);
    fs.rmSync(path.dirname(attachFiles[0].fsPath), { recursive: true, force: true });
  });

  it('CodeBuddy 使用 codeAction 且带上 @Database 上下文项', async () => {
    mocks.availableCommands = ['tencentcloud.codingcopilot.codeAction', 'workbench.action.chat.open'];
    const bridge = new ChatContextBridge();
    const ok = await bridge.attachToChat(context, { nativeTools: false });
    expect(ok).toBe(true);
    expect(mocks.showErrorMessage).not.toHaveBeenCalled();
    const call = mocks.executeCommand.mock.calls.find(([id]) => id === 'tencentcloud.codingcopilot.codeAction');
    expect(call).toBeTruthy();
    expect(call![1].contextsInfo[0]).toMatchObject({
      mentionType: 'terminal',
      label: '@Database · db_account.users',
    });
    expect(call![1].options).toEqual({ autoSend: false });
  });

  it('Trae 使用 terminalPayload 注入', async () => {
    mocks.availableCommands = ['workbench.action.chat.icube.open'];
    const bridge = new ChatContextBridge();
    const ok = await bridge.attachToChat(context, { nativeTools: false });
    expect(ok).toBe(true);
    expect(mocks.showErrorMessage).not.toHaveBeenCalled();
    const call = mocks.executeCommand.mock.calls.find(([id]) => id === 'workbench.action.chat.icube.open');
    expect(call).toBeTruthy();
    expect(call![1].terminalPayload.output).toContain('## 表：users');
  });

  it('Cline 走剪贴板 + 聚焦输入框 + 粘贴', async () => {
    mocks.availableCommands = [
      'cline.focusChatInput',
      'editor.action.clipboardPasteAction',
    ];
    const bridge = new ChatContextBridge();
    vi.spyOn(bridge, 'capability').mockResolvedValue({
      available: true,
      adapter: 'clipboard-focus',
      focusCommand: 'cline.focusChatInput',
    });
    const ok = await bridge.attachToChat(context, { nativeTools: false });
    expect(ok).toBe(true);
    expect(mocks.writeText).toHaveBeenCalledWith(expect.stringContaining('## 表：users'));
    expect(mocks.executeCommand).toHaveBeenCalledWith('cline.focusChatInput');
    expect(mocks.executeCommand).toHaveBeenCalledWith('editor.action.clipboardPasteAction');
    vi.restoreAllMocks();
  });
});
