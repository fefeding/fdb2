// MCP stdio 子进程入口必须在加载 server/index.ts 之前设置数据目录与 SQLite 偏好。
// 与 prelude.ts 保持一致的数据目录规则；环境变量由扩展宿主下发。
import * as os from 'os';
import * as path from 'path';

if (!process.env.DB_TOOL_DATA_DIR) {
  process.env.DB_TOOL_DATA_DIR = path.join(os.homedir(), '.fdb2');
}
process.env.DB_TOOL_SQLITE_PREFER_NODE = '1';

export {};
