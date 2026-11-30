// 在任何 server 模块导入之前，先配置好数据目录与环境变量。
// server 顶层会 new ConnectionService()，其构造时即读取 DB_TOOL_DATA_DIR，
// 因此本文件必须在 extension.ts 的其他 import（间接引入 server）之前执行。
import 'reflect-metadata';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

// 允许用户通过 settings.json 的 dbtool.dataDir 覆盖；否则与桌面端 db_tool 共享用户主目录下的 .fdb2，
// 从而直接复用已在桌面端保存的数据库连接配置（connections.json）。
function resolveDataDir(): string {
  let cfg = '';
  try {
    cfg = vscode.workspace.getConfiguration('dbtool').get<string>('dataDir') || '';
  } catch {
    /* 在极少数尚无 vscode 上下文的场景下忽略 */
  }
  if (cfg && cfg.trim()) return cfg.trim();
  if (process.env.DB_TOOL_DATA_DIR) return process.env.DB_TOOL_DATA_DIR;
  return path.join(os.homedir(), '.fdb2');
}

if (!process.env.DB_TOOL_DATA_DIR) {
  process.env.DB_TOOL_DATA_DIR = resolveDataDir();
}

// 扩展宿主里的 Node ABI 与开发/构建环境常常不同（例如宿主 ABI 148 vs 本地编译的 137），
// 原生 better-sqlite3 的 .node 绑定会直接加载失败。标记后 server 层会优先用宿主自带的
// node:sqlite，彻底避免在 VSCode 宿主里触发那条 NODE_MODULE_VERSION 报错。
process.env.DB_TOOL_SQLITE_PREFER_NODE = '1';

export {};
