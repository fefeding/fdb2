/**
 * AI 对话数据库工具桥接：
 * - 维护「已添加到对话」的连接/库/表引用（落盘到数据目录，供 MCP 子进程读取）；
 * - 官方 VSCode：通过 vscode.lm.registerTool 注册原生只读工具；
 * - CodeBuddy：通过内部命令注册 stdio MCP server；
 * - 其它宿主：把 MCP 配置复制到剪贴板，由用户一次性粘贴。
 *
 * 原生 LM 工具与 MCP 子进程共用 chat-tools-core 的实现，能力边界完全一致。
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { isOfficialVsCode } from '../chat-capability';
import type { DatabaseBridge } from './DatabaseBridge';
import { readAttachments, writeAttachments } from './chat-attachments';
import {
  CHAT_TOOL_DEFINITIONS,
  dedupeRefs,
  runChatTool,
  type DbChatRef,
} from './chat-tools-core';
import {
  CHAT_WRITE_TOOL_DEFINITIONS,
  runChatWriteTool,
  validateWriteSql,
  type WriteChange,
} from './chat-write-tools';

const CODEBUDDY_REGISTER_MCP = 'tencentcloud.codingcopilot.mcp.registerServer';
const CODEBUDDY_UNREGISTER_MCP = 'tencentcloud.codingcopilot.mcp.unregisterServer';

export type ToolRegistration = 'registered' | 'clipboard' | 'unavailable';

export interface ChatAttachResult {
  refs: DbChatRef[];
  registration: ToolRegistration;
  nativeTools: boolean;
  mcpHint?: string;
}

function hostName(): string {
  const env = vscode.env as any;
  return `${env?.appName || ''} ${env?.appHost || ''}`;
}

export class DbChatTools implements vscode.Disposable {
  log: ((line: string) => void) | undefined;
  private registeredWithCodeBuddy = false;
  private readonly indicator: vscode.StatusBarItem;
  private readonly toolDisposables: vscode.Disposable[] = [];
  private readonly writeToolDisposables: vscode.Disposable[] = [];
  private readonly configListener: vscode.Disposable;

  constructor(private readonly bridge: DatabaseBridge) {
    this.indicator = vscode.window.createStatusBarItem(
      'dbtool.chat',
      vscode.StatusBarAlignment.Left,
      52
    );
    this.indicator.command = 'dbtool.clearChatContext';
    this.registerNativeTools();
    this.syncWriteTools();
    this.configListener = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('dbtool.ai.enableWrite')) this.syncWriteTools();
    });
    this.apply(readAttachments());
  }

  get nativeTools(): boolean {
    return (
      typeof (vscode as any).lm?.registerTool === 'function' &&
      isOfficialVsCode(hostName())
    );
  }

  get writeEnabled(): boolean {
    return vscode.workspace.getConfiguration('dbtool').get<boolean>('ai.enableWrite') === true;
  }

  get allowProductionWrite(): boolean {
    return vscode.workspace.getConfiguration('dbtool').get<boolean>('ai.allowProductionWrite') === true;
  }

  /** 统一的写操作人工确认（AI 写工具与 .sql 文件执行共用）。 */
  async confirmWrite(change: WriteChange): Promise<boolean> {
    const riskTag = change.risk === 'high' ? '高危' : change.risk === 'medium' ? '需谨慎' : '低风险';
    const envTag = change.environment ? `【${change.environment}】` : '';
    const detail = [
      `连接：${change.connectionId}${change.database ? ' / ' + change.database : ''}`,
      `环境：${change.environment || '未标记'}`,
      `风险：${riskTag}`,
      '',
      change.sql.slice(0, 1200) + (change.sql.length > 1200 ? '\n…（SQL 过长，已截断显示）' : ''),
      '',
      '如非预期请点击「取消」；可在设置中关闭 dbtool.ai.enableWrite。',
    ].join('\n');
    const pick = await vscode.window.showWarningMessage(
      `${envTag}fdb2 请求执行${riskTag}写操作，是否继续？`,
      { modal: true, detail },
      '确认执行'
    );
    return pick === '确认执行';
  }

  /** 对手动执行的写 SQL 做环境/只读策略校验 + 人工确认后再执行。 */
  async authorizeAndRunWrite(connectionId: string, database: string | undefined, sql: string): Promise<any> {
    const { risk } = validateWriteSql(sql);
    const conns = (await this.bridge.call<any[]>('/api/database/getConnections')) || [];
    const conn = conns.find((c) => c?.id === connectionId);
    const environment = String(conn?.environment || '');
    const readOnly = !!conn?.readOnly;
    const change: WriteChange = {
      changeId: 'manual',
      connectionId,
      database,
      sql,
      risk,
      environment,
      readOnly,
      scopeFingerprint: '', // 手动执行不走 changeId 授权链
      createdAt: Date.now(),
    };
    if (readOnly) throw new Error('该连接开启了只读模式，写操作已被拒绝。');
    if (environment === 'production' && !this.allowProductionWrite) {
      throw new Error('生产环境默认禁止写操作；如需开启请设置 dbtool.ai.allowProductionWrite = true。');
    }
    if (!(await this.confirmWrite(change))) return undefined;
    return this.bridge.call('/api/database/executeQuery', {
      id: connectionId,
      sql,
      ...(database ? { database } : {}),
    });
  }

  /** 追加引用并注册/提供工具入口。 */
  async attach(refs: DbChatRef[], extensionPath: string): Promise<ChatAttachResult> {
    const merged = dedupeRefs([...readAttachments(), ...refs]);
    writeAttachments(merged);
    const registration = this.nativeTools
      ? 'registered'
      : await this.ensureMcp(extensionPath);
    this.apply(merged);
    return {
      refs: merged,
      registration,
      nativeTools: this.nativeTools,
      mcpHint: this.hintOf(registration),
    };
  }

  /** 清除全部引用（同时注销 CodeBuddy 的临时 MCP 注册）。 */
  async clear(): Promise<void> {
    writeAttachments([]);
    this.unregisterMcp();
    this.apply([]);
  }

  /** 把 MCP 配置写入剪贴板（命令入口，也用于非 CodeBuddy 宿主）。 */
  async copyConfig(extensionPath: string): Promise<void> {
    const server = this.serverConfig(extensionPath);
    if (!server) {
      vscode.window.showErrorMessage('未找到 MCP 入口 dist/mcp.js，请先构建扩展。');
      return;
    }
    await vscode.env.clipboard.writeText(this.configText(server));
    vscode.window.showInformationMessage(
      'fdb2 MCP 配置已复制到剪贴板，粘贴到 AI 编辑器的 MCP 设置后即可用工具分析数据。'
    );
  }

  dispose(): void {
    this.unregisterMcp();
    this.configListener.dispose();
    for (const d of this.toolDisposables) d.dispose();
    this.toolDisposables.length = 0;
    this.disposeWriteTools();
    this.indicator.dispose();
  }

  private hintOf(registration: ToolRegistration): string | undefined {
    if (registration === 'clipboard') {
      return '[dbtool] MCP 配置已复制到剪贴板：请粘贴到 AI 编辑器的 MCP 设置，之后即可调用 dbtool_* 工具做进一步查询分析。';
    }
    if (registration === 'unavailable') {
      return '[dbtool] 当前宿主未检测到原生 LM 工具或 MCP 入口，无法按需读取表结构与数据；请配置 MCP 后使用 dbtool_* 工具。';
    }
    return undefined;
  }

  private apply(refs: DbChatRef[]): void {
    vscode.commands
      .executeCommand('setContext', 'dbtool.chatBound', refs.length > 0)
      .then(undefined, () => undefined);
    if (refs.length) {
      this.indicator.text = `$(database) fdb2: ${refs.length} 个引用`;
      this.indicator.tooltip = 'AI 对话已绑定数据库引用（点击清除）';
      this.indicator.show();
    } else {
      this.indicator.hide();
    }
  }

  private serverConfig(
    extensionPath: string
  ): { type: 'stdio'; command: string; args: string[]; env?: Record<string, string> } | null {
    const script = path.join(extensionPath, 'dist', 'mcp.js');
    if (!fs.existsSync(script)) return null;
    const nodeBin = process.execPath;
    const env: Record<string, string> = {};
    // VSCode / CodeBuddy 等 Electron 宿主下 execPath 是 Electron 主程序，需以 Node 模式拉起 mcp.js
    if (process.versions.electron) {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    if (process.env.DB_TOOL_DATA_DIR) env.DB_TOOL_DATA_DIR = process.env.DB_TOOL_DATA_DIR;
    env.DB_TOOL_SQLITE_PREFER_NODE = '1';
    return {
      type: 'stdio',
      command: nodeBin,
      args: [script],
      env,
    };
  }

  private configText(server: Record<string, unknown>): string {
    return JSON.stringify({ mcpServers: { fdb2: server } }, null, 2);
  }

  private async ensureMcp(extensionPath: string): Promise<ToolRegistration> {
    const server = this.serverConfig(extensionPath);
    if (!server) return 'unavailable';
    try {
      const commands = await vscode.commands.getCommands(true);
      if (commands.includes(CODEBUDDY_REGISTER_MCP)) {
        await vscode.commands.executeCommand(CODEBUDDY_REGISTER_MCP, {
          extensionId: 'fefeding.vscode-fdb2',
          name: 'fdb2',
          config: server,
        });
        this.registeredWithCodeBuddy = true;
        return 'registered';
      }
    } catch (e) {
      this.log?.(`[fdb2] register MCP failed: ${(e as Error)?.message || e}`);
    }
    try {
      await vscode.env.clipboard.writeText(this.configText(server));
      return 'clipboard';
    } catch {
      return 'unavailable';
    }
  }

  private unregisterMcp(): void {
    if (!this.registeredWithCodeBuddy) return;
    this.registeredWithCodeBuddy = false;
    vscode.commands
      .executeCommand(CODEBUDDY_UNREGISTER_MCP, {
        extensionId: 'fefeding.vscode-fdb2',
        name: 'fdb2',
      })
      .then(undefined, () => undefined);
  }

  /** 官方 VSCode + vscode.lm：原生工具直接由扩展注册，无需 MCP 配置。 */
  private registerNativeTools(): void {
    const lm = (vscode as any).lm;
    if (!lm || typeof lm.registerTool !== 'function') return;
    if (typeof vscode.LanguageModelToolResult !== 'function' || typeof vscode.LanguageModelTextPart !== 'function') {
      return;
    }

    for (const def of CHAT_TOOL_DEFINITIONS) {
      this.toolDisposables.push(
        lm.registerTool(def.name, {
          invoke: async (options: any) => {
            try {
              const text = await runChatTool(this.bridge, readAttachments(), def.name, options?.input || {});
              return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(text),
              ]);
            } catch (e: any) {
              return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(e?.message || String(e)),
              ]);
            }
          },
          prepareInvocation: () => ({
            invocationMessage: def.invocationMessage,
            ...(def.confirmation
              ? {
                  confirmationMessages: {
                    title: def.invocationMessage,
                    message: new vscode.MarkdownString(def.confirmation),
                  },
                }
              : {}),
          }),
        })
      );
    }
  }

  private disposeWriteTools(): void {
    for (const d of this.writeToolDisposables) d.dispose();
    this.writeToolDisposables.length = 0;
  }

  /** 仅当 dbtool.ai.enableWrite 开启时向模型暴露写工具；设置切换即时生效。 */
  private syncWriteTools(): void {
    this.disposeWriteTools();
    const enabled = this.writeEnabled;
    vscode.commands
      .executeCommand('setContext', 'dbtool.aiWriteEnabled', enabled)
      .then(undefined, () => undefined);
    if (!enabled) return;
    const lm = (vscode as any).lm;
    if (!lm || typeof lm.registerTool !== 'function') return;
    if (typeof vscode.LanguageModelToolResult !== 'function' || typeof vscode.LanguageModelTextPart !== 'function') {
      return;
    }
    for (const def of CHAT_WRITE_TOOL_DEFINITIONS) {
      this.writeToolDisposables.push(
        lm.registerTool(def.name, {
          invoke: async (options: any) => {
            try {
              if (!this.writeEnabled) {
                return new vscode.LanguageModelToolResult([
                  new vscode.LanguageModelTextPart(
                    'AI 写操作未启用。请在 VSCode 设置中开启 dbtool.ai.enableWrite = true 后重试；当前仅提供只读分析工具。'
                  ),
                ]);
              }
              const { text, applied } = await runChatWriteTool(
                {
                  api: this.bridge,
                  refs: readAttachments(),
                  allowProduction: this.allowProductionWrite,
                  sessionId: 'vscode-host',
                  confirm: (change) => this.confirmWrite(change),
                },
                def.name,
                options?.input || {}
              );
              if (applied) this.log?.(`[fdb2] AI 已执行写操作: ${applied.connectionId} ${applied.sql.slice(0, 160)}`);
              return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(text),
              ]);
            } catch (e: any) {
              return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(e?.message || String(e)),
              ]);
            }
          },
          prepareInvocation: () => ({
            invocationMessage: def.invocationMessage,
            ...(def.confirmation
              ? {
                  confirmationMessages: {
                    title: def.invocationMessage,
                    message: new vscode.MarkdownString(def.confirmation),
                  },
                }
              : {}),
          }),
        })
      );
    }
  }
}
