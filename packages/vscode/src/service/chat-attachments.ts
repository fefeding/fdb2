/**
 * AI 对话引用持久化（纯文件 I/O，不依赖 vscode API，供扩展宿主与 MCP 子进程共用）。
 * 文件仅保存连接/库/表标识，不含任何密码或令牌。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { dedupeRefs, type DbChatRef } from './chat-tools-core';

export const ATTACHMENT_FILE = 'fdb2-chat-attachments.json';

export function dataDir(): string {
  return process.env.DB_TOOL_DATA_DIR || path.join(os.homedir(), '.fdb2');
}

export function attachmentPath(): string {
  return path.join(dataDir(), ATTACHMENT_FILE);
}

export function readAttachments(): DbChatRef[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(attachmentPath(), 'utf8'));
    return dedupeRefs(Array.isArray(parsed?.refs) ? parsed.refs : []);
  } catch {
    return [];
  }
}

export function writeAttachments(refs: DbChatRef[]): void {
  fs.mkdirSync(dataDir(), { recursive: true });
  const clean = dedupeRefs(refs);
  fs.writeFileSync(
    attachmentPath(),
    JSON.stringify({ attachedAt: Date.now(), refs: clean }, null, 2),
    { encoding: 'utf8', mode: 0o600 }
  );
}
