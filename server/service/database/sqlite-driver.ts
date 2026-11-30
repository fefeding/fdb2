import * as fs from 'fs';

/**
 * SQLite 驱动适配。
 *
 * TypeORM 的 better-sqlite3 驱动会 require('better-sqlite3')，而原生 .node 绑定与
 * Node 的 ABI 一一对应。VSCode / CodeBuddy 扩展宿主使用的 Node ABI 可能与开发环境
 * （以及桌面端 Electron）不同，此时 require 会抛 NODE_MODULE_VERSION 不匹配。
 *
 * 这里优先使用原生 better-sqlite3（行为与性能不变）；加载失败时降级到 Node 内置
 * node:sqlite（Node >= 22.5），并以 better-sqlite3 的最小 API 兼容层交给 TypeORM。
 * 兼容层实现 TypeORM BetterSqlite3Driver / QueryRunner 实际用到的接口：
 *   new Database(path, options)、prepare(sql) -> { reader, all, get, run }、
 *   pragma(sql)、exec(sql)、close()。
 */

type SqliteDatabaseCtor = new (database: string, options?: any) => any;

let resolved: SqliteDatabaseCtor | undefined;

function tryNodeSqlite(): SqliteDatabaseCtor | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodeSqlite = require('node:sqlite');
    if (typeof nodeSqlite?.DatabaseSync !== 'function') return undefined;
    return createNodeSqliteDriver(nodeSqlite.DatabaseSync);
  } catch {
    return undefined;
  }
}

/** 返回可直接传给 TypeORM `driver` 选项的构造函数。 */
export function getSqliteDriver(): SqliteDatabaseCtor {
  if (resolved) return resolved;

  // VSCode 扩展宿主（prelude.ts 打标）优先用宿主内置的 node:sqlite，
  // 连 require('better-sqlite3') 都不尝试，避免 NODE_MODULE_VERSION 报错出现在日志/界面。
  if (process.env.DB_TOOL_SQLITE_PREFER_NODE === '1') {
    resolved = tryNodeSqlite();
    if (resolved) return resolved;
  }

  try {
    resolved = require('better-sqlite3') as SqliteDatabaseCtor;
    return resolved;
  } catch (nativeError: any) {
    const nodeDriver = tryNodeSqlite();
    if (nodeDriver) {
      console.warn('[fdb2] better-sqlite3 加载失败，SQLite 改用 Node 内置 node:sqlite 驱动。');
      resolved = nodeDriver;
      return resolved;
    }
    // 两条路都走不通时保留原始错误：它对用户更有诊断价值
    throw nativeError;
  }
}

/** 供测试/显式指定使用：基于 node:sqlite 的 better-sqlite3 兼容构造函数。 */
export function createNodeSqliteDriver(DatabaseSync: any): SqliteDatabaseCtor {
  return class NodeSqliteDatabase {
    private db: any;

    constructor(database: string, options: any = {}) {
      if (options.fileMustExist && database !== ':memory:' && !fs.existsSync(database)) {
        const error: any = new Error(`SQLITE_CANTOPEN: unable to open database file ${database}`);
        error.code = 'SQLITE_CANTOPEN';
        throw error;
      }
      this.db = new DatabaseSync(database, {
        readOnly: !!options.readonly,
        timeout: options.timeout ?? 5000,
        enableForeignKeyConstraints: true
      });
    }

    prepare(sql: string) {
      const stmt = this.db.prepare(sql);
      // better-sqlite3 用 stmt.reader 区分返回行与写入；node:sqlite 没有该属性。
      // columns() 对 SELECT / PRAGMA 读取 / INSERT ... RETURNING 均返回列定义。
      let reader = false;
      try {
        reader = Array.isArray(stmt.columns()) && stmt.columns().length > 0;
      } catch {
        reader = /^\s*(?:select|with|pragma|explain|values)\b/i.test(sql);
      }
      // node:sqlite 返回无原型对象；better-sqlite3 返回普通对象，
      // 统一转一遍，避免上层调用 hasOwnProperty 等方法时报错。
      const plain = (row: any) =>
        row && typeof row === 'object' && Object.getPrototypeOf(row) !== Object.prototype
          ? { ...row }
          : row;
      return {
        reader,
        all: (...params: any[]) => stmt.all(...params).map(plain),
        get: (...params: any[]) => plain(stmt.get(...params)),
        run: (...params: any[]) => {
          const result = stmt.run(...params);
          return {
            changes: Number(result?.changes ?? 0),
            lastInsertRowid: result?.lastInsertRowid ?? 0
          };
        }
      };
    }

    pragma(sql: string): any[] {
      return this.db.prepare(`PRAGMA ${sql}`).all();
    }

    exec(sql: string): this {
      this.db.exec(sql);
      return this;
    }

    close(): void {
      this.db.close();
    }
  } as SqliteDatabaseCtor;
}
