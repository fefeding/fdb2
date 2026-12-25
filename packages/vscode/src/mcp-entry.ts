#!/usr/bin/env node
/**
 * fdb2 MCP stdio 服务（零第三方协议依赖，仅用 Node 内置模块）。
 *
 * 让支持 MCP 的 AI 编辑器（CodeBuddy / Cursor 等）在对话中调用 dbtool_* 只读工具，
 * 直接分析用户「添加到 AI 对话」的连接/库/表。
 * - 会话范围来自数据目录下的 fdb2-chat-attachments.json（宿主添加引用时写入），
 *   每次调用重新读取；工具自身不接收凭据，也拒绝访问未添加的库/表。
 * - 直接复用 db_tool 的 handleDatabaseRoutes（与扩展宿主同进程内逻辑），无需额外 HTTP 端口。
 * - stdout 被 MCP 协议占用，所有日志只写 stderr。
 */
import './mcp-prelude';

import { DatabaseBridge } from './service/DatabaseBridge';
import { readAttachments } from './service/chat-attachments';
import { CHAT_TOOL_DEFINITIONS, runChatTool } from './service/chat-tools-core';

const SERVER_NAME = 'fdb2';
const SERVER_VERSION = '1.3.5';
/** 兼容 initialize 握手与新版逐请求 _meta 双时代协议 */
const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', '2026-07-28'];

const bridge = new DatabaseBridge();

interface RpcRequest {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: any;
}

function reply(msg: Record<string, any>): void {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
}

function result(id: number | string | null, value: any): void {
  reply({ id, result: value });
}

function error(id: number | string | null, code: number, message: string): void {
  reply({ id, error: { code, message } });
}

async function handle(req: RpcRequest): Promise<void> {
  const id = req.id ?? null;
  const method = String(req.method || '');
  const params = req.params || {};

  if (method === 'initialize') {
    const requested = String(params?.protocolVersion || '');
    result(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions:
        'fdb2 provides read-only database analysis tools scoped to the references the user explicitly attached to AI chat. Call dbtool_attached first. Only attached connections/databases/tables are accessible: connection-level attachments allow the whole connection, database-level attachments are limited to that database, table-level attachments only allow SQL whose FROM/JOIN tables are all attached. Always bound SQL with LIMIT or aggregation. MongoDB uses dbtool_aggregate instead of dbtool_query. Tool names may be namespaced by the client (e.g. fdb2_dbtool_attached). Writes are rejected.',
    });
    return;
  }

  if (method === 'ping') {
    result(id, {});
    return;
  }

  if (method === 'tools/list') {
    result(id, {
      tools: CHAT_TOOL_DEFINITIONS.map((d) => ({
        name: d.name,
        description: d.description,
        inputSchema: d.inputSchema,
      })),
    });
    return;
  }

  if (method === 'tools/call') {
    const name = String(params?.name || '');
    try {
      const text = await runChatTool(bridge, readAttachments(), name, params?.arguments || {});
      result(id, { content: [{ type: 'text', text }] });
    } catch (e: any) {
      const message = e?.message || String(e);
      process.stderr.write(`[fdb2-mcp] tool ${name} failed: ${message}\n`);
      result(id, { content: [{ type: 'text', text: message }], isError: true });
    }
    return;
  }

  // 通知类消息无需回包
  if (method.startsWith('notifications/')) return;
  error(id, -32601, `Method not found: ${method}`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf('\n');
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    idx = buffer.indexOf('\n');
    if (!line) continue;
    let req: RpcRequest;
    try {
      req = JSON.parse(line);
    } catch (e) {
      error(null, -32700, `Parse error: ${(e as Error)?.message || e}`);
      continue;
    }
    handle(req).catch((e) => {
      error(req.id ?? null, -32603, (e as Error)?.message || String(e));
    });
  }
});
process.stdin.on('end', () => process.exit(0));
