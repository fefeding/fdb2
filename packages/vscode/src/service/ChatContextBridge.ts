/**
 * 多编辑器 AI 对话上下文桥接（扩展宿主侧，参考 AICmd 插件的设计）。
 *
 * - CodeBuddy：tencentcloud.codingcopilot.codeAction + terminal mention，形成 @Database 上下文项；
 * - Trae：workbench.action.chat.icube.open + terminalPayload；
 * - 原生 VSCode 1.105+：workbench.action.chat.open + attachFiles，把轻量引用与按需提示词
 *   写进以引用命名的 .md 文件，作为「引用 chip」加入输入框（不把大量文本灌进输入框）；
 *   1.99–1.104 退回工具引用 chip，更早版本退回文本预填；
 * - Cursor / Windsurf：workbench.action.chat.open，以 isPartialQuery 把文本留在输入框；
 * - Cline / Continue / Roo Code：聚焦各自输入框后粘贴，不自动发送；
 * - 其它宿主：写入剪贴板并提示手动粘贴。
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { refKey } from './chat-tools-core';
import {
  CHAT_COMMANDS as COMMANDS,
  detectChatCapability,
  isAiChatExtension,
  normalizeHost,
  type ChatContextCapability,
} from '../chat-capability';
import type { BuiltChatContext } from './chat-prompt';

/** 原生 VSCode 1.99–1.104 工具引用 chip 对应的工具 id（package.json languageModelTools 中声明） */
const NATIVE_TOOL_REFERENCE_ID = 'dbtool_attached';

const CHAT_VIEW_COMMANDS = [
  'workbench.view.chat',
  'workbench.panel.chat.view.copilot',
  'workbench.panel.chat.view.github.copilot-chat',
];
const CHAT_ATTACH_FILE_COMMAND = 'workbench.action.chat.attachFile';

/** 聊天视图是否已首次显示（首次显示时 widget/session 需要异步初始化） */
let chatViewReady = false;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function vsCodeAtLeast(major: number, minor: number): boolean {
  const [currentMajor, currentMinor] = vscode.version.split('.').map(Number);
  return currentMajor > major || (currentMajor === major && currentMinor >= minor);
}

function hostName(): string {
  const env = vscode.env as any;
  return `${env?.appName || ''} ${env?.appHost || ''}`;
}

function activeAiChatExtensions(): string[] {
  return vscode.extensions.all
    .filter((extension) => extension.isActive && isAiChatExtension(extension.id))
    .map((extension) => extension.id.toLowerCase());
}

/**
 * 以当前引用集合生成稳定、有辨识度的上下文文件，作为原生 VSCode 聊天输入框里唯一的引用 chip。
 * 文件名包含引用标识摘要而非时间戳：重复添加同一引用会复用同一 URI（VSCode 按 URI 去重），不会出现两个文件。
 */
function referenceFile(context: BuiltChatContext): vscode.Uri {
  const safeName =
    context.name.replace(/[^\p{L}\p{N}._@-]+/gu, '_').slice(0, 64) || 'fdb2';
  const hash = crypto
    .createHash('sha1')
    .update(context.refs.map(refKey).sort().join('\n'))
    .digest('hex')
    .slice(0, 8);
  const dir = path.join(os.tmpdir(), 'fdb2-chat');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `fdb2-ref-${safeName}-${hash}.md`);
  fs.writeFileSync(file, context.text, { encoding: 'utf8', mode: 0o600 });
  pruneReferenceFiles(dir, file);
  return vscode.Uri.file(file);
}

function pruneReferenceFiles(dir: string, keep: string): void {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      const full = path.join(dir, name);
      if (full === keep) continue;
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > 24 * 60 * 60 * 1000) fs.unlinkSync(full);
    }
  } catch { /* 清理失败不影响主流程 */ }
}

interface ChatOpenExtra {
  attachFiles?: vscode.Uri[];
  toolIds?: string[];
}

/**
 * 打开通用 AI 对话框并把 text 预填到输入框（不自动发送）。
 * 单独执行 workbench.action.chat.open 在部分宿主会静默无反应，
 * 因此先显式打开聊天视图，再用 isPartialQuery 预填，最后以 quickChat 兜底。
 */
async function openWorkbenchChat(text: string, extra: ChatOpenExtra = {}): Promise<void> {
  const commands = await vscode.commands.getCommands(true);
  const has = (id: string) => commands.includes(id);
  const errors: unknown[] = [];
  const firstReveal = !chatViewReady;

  for (const id of CHAT_VIEW_COMMANDS) {
    if (!has(id)) continue;
    try {
      await vscode.commands.executeCommand(id);
      break;
    } catch (e) {
      errors.push(e);
    }
  }

  // 首次显示聊天视图时，chat widget / session 仍在异步创建；
  // 立刻调用 chat.open + attachFiles，附件会被随后初始化的会话清空，
  // 表现为「第一次只打开对话框、没有引用，第二次才有」。
  if (firstReveal) {
    await delay(400);
    chatViewReady = true;
  }

  try {
    await vscode.commands.executeCommand(COMMANDS.workbenchChat, {
      query: text,
      isPartialQuery: true,
      ...(extra.attachFiles ? { attachFiles: extra.attachFiles } : {}),
      ...(extra.toolIds ? { toolIds: extra.toolIds } : {}),
    });
    // 幂等补挂：VSCode 的 attachmentModel.addContext 按 URI 去重，
    // 因此 chat.open 已成功附加时不会重复；首次打开忽略 attachFiles 时可兜底。
    if (extra.attachFiles?.length && has(CHAT_ATTACH_FILE_COMMAND)) {
      if (firstReveal) await delay(150);
      for (const file of extra.attachFiles) {
        try {
          await vscode.commands.executeCommand(CHAT_ATTACH_FILE_COMMAND, file);
        } catch (e) {
          errors.push(e);
        }
      }
    }
    return;
  } catch (e) {
    errors.push(e);
  }

  try {
    await vscode.commands.executeCommand('workbench.action.quickChat', { query: text });
    return;
  } catch (e) {
    errors.push(e);
  }

  throw new Error(
    errors.map((e) => (e as Error)?.message || String(e)).join('; ') || 'workbench chat open failed'
  );
}

export interface ChatAttachOptions {
  nativeTools: boolean;
  /** CodeBuddy / 其它 MCP 宿主已注册的工具提示（可选） */
  mcpHint?: string;
}

export class ChatContextBridge implements vscode.Disposable {
  log: ((line: string) => void) | undefined;

  async capability(): Promise<ChatContextCapability> {
    try {
      return detectChatCapability({
        commands: await vscode.commands.getCommands(true),
        host: normalizeHost(hostName()),
        activeExtensions: activeAiChatExtensions(),
      });
    } catch {
      return { available: false };
    }
  }

  async attachToChat(context: BuiltChatContext, options: ChatAttachOptions): Promise<boolean> {
    let adapter = 'unknown';
    try {
      const detected = await this.capability();
      const capability: ChatContextCapability =
        detected.available && detected.adapter
          ? detected
          : { available: true, adapter: 'clipboard', host: detected.host };
      adapter = capability.adapter || 'unknown';
      this.log?.(
        `[fdb2] attachToChat adapter=${adapter} host=${capability.host || ''} ` +
          `refs=${context.refs.length} nativeTools=${!!options.nativeTools}`
      );

      const label = `@Database · ${context.title}`;
      const text = options.mcpHint ? `${context.text}\n${options.mcpHint}\n` : context.text;
      const lines = text.split('\n');

      switch (capability.adapter) {
        case 'codebuddy':
          await vscode.commands.executeCommand(COMMANDS.codebuddy, {
            contextsInfo: [
              {
                type: 'context',
                mentionType: 'terminal',
                label,
                value: '',
                displayText: label,
                title: text,
                terminalSelection: text,
                terminalName: label,
                terminalCommand: '',
                terminalCwd: '',
                terminalLineCount: lines.length,
                terminalTruncated: false,
              },
            ],
            options: { autoSend: false },
          });
          return true;

        case 'trae':
          await vscode.commands.executeCommand(COMMANDS.trae, {
            addToChat: true,
            keepOpen: true,
            terminalPayload: {
              terminalId: `fdb2:${context.refs.length}:${context.title}`,
              command: '',
              output: text,
              selection: text,
              selectionLines: lines,
              range: {
                start: { x: 0, y: 0 },
                end: { x: lines[lines.length - 1]?.length || 0, y: lines.length - 1 },
              },
            },
          });
          return true;

        case 'workbench-chat':
          if (options.nativeTools && vsCodeAtLeast(1, 105)) {
            const ref = referenceFile(context);
            this.log?.(`[fdb2] attachToChat using contextual reference chip: ${ref.fsPath}`);
            // 只挂一个按当前引用命名的 chip；dbtool_* 工具通过 dbtool.chatBound 在 Agent 模式自动启用，
            // 不再额外挂通用的 #dbtoolAttached 工具 chip。
            await openWorkbenchChat(' ', { attachFiles: [ref] });
          } else if (options.nativeTools && vsCodeAtLeast(1, 99)) {
            this.log?.('[fdb2] attachToChat using tool reference chip');
            await openWorkbenchChat(
              `[fdb2] 已添加数据库引用「${context.title}」，可使用下方 dbtool_attached 等工具分析数据。`,
              { toolIds: [NATIVE_TOOL_REFERENCE_ID] }
            );
          } else {
            await openWorkbenchChat(text);
          }
          return true;

        case 'clipboard-focus':
          if (!capability.focusCommand) {
            await openWorkbenchChat(text);
            return true;
          }
          await vscode.env.clipboard.writeText(text);
          await vscode.commands.executeCommand(capability.focusCommand);
          await vscode.commands.executeCommand(COMMANDS.paste);
          return true;

        case 'clipboard':
          try {
            await openWorkbenchChat(text);
            return true;
          } catch {
            await vscode.env.clipboard.writeText(text);
            vscode.window.showInformationMessage(
              'fdb2 数据库上下文已复制，请粘贴到 AI 对话框后再提问。'
            );
            return true;
          }

        default:
          return false;
      }
    } catch (e) {
      const message = (e as Error)?.message || String(e);
      this.log?.(`[fdb2] attachToChat failed (${adapter}): ${message}`);
      vscode.window.showErrorMessage(`添加到 AI 对话失败（${adapter}）：${message}`);
      return false;
    }
  }

  dispose(): void {
    /* 无外部资源 */
  }
}
