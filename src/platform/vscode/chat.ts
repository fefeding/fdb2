/**
 * VSCode WebView 工作台 → 扩展宿主「添加到 AI 对话」通道。
 * 仅在 VSCode 扩展构建的 webview 中生效，桌面端 / 浏览器构建自动隐藏入口且为空操作。
 */
import { getVSCodeBridge } from './bridge';
import { isVscodeWebview } from './rpc';

export interface VscodeChatRef {
  connectionId: string;
  database?: string;
  table?: string;
}

export function vscodeIsChatAvailable(): boolean {
  return isVscodeWebview();
}

export function vscodeAddToChat(refs: VscodeChatRef[]): void {
  if (!isVscodeWebview() || !refs.length) return;
  getVSCodeBridge().postMessage({ command: 'addToChat', data: { refs } });
}
