import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import * as http from 'node:http';

describe('/api/database/compareSchemas 端到端（SQLite）', () => {
  let tmp: string;
  let handle: typeof import('../../server/index').handleDatabaseRoutes;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-schema-diff-'));
    process.env.DB_TOOL_DATA_DIR = tmp;
    process.env.DB_TOOL_SQLITE_PREFER_NODE = '1';
    const srcFile = path.join(tmp, 'src.db');
    const dstFile = path.join(tmp, 'dst.db');
    for (const [file, stmts] of [
      [srcFile, [
        'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)',
        'CREATE TABLE legacy (id INTEGER PRIMARY KEY)',
      ]],
      [dstFile, [
        'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT)',
        'CREATE TABLE orders (id INTEGER PRIMARY KEY, amount REAL)',
      ]],
    ] as Array<[string, string[]]>) {
      const db = new DatabaseSync(file);
      for (const sql of stmts) db.exec(sql);
      db.close();
    }
    fs.writeFileSync(path.join(tmp, 'connections.json'), JSON.stringify([
      { id: 'c1', name: 'source', type: 'sqlite', database: srcFile, options: {} },
      { id: 'c2', name: 'target', type: 'sqlite', database: dstFile, options: {} },
    ]));
    handle = (await import('../../server/index')).handleDatabaseRoutes;
  });

  afterAll(() => {
    delete process.env.DB_TOOL_DATA_DIR;
    delete process.env.DB_TOOL_SQLITE_PREFER_NODE;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('生成建表、删表与改表 DDL，且同结构对比为空', async () => {
    const diff: any = await handle('/api/database/compareSchemas', {
      source: { id: 'c1', database: 'main' },
      target: { id: 'c2', database: 'main' },
    });
    expect(diff.addedTables).toContain('orders');
    expect(diff.droppedTables).toContain('legacy');
    expect(diff.modifiedTables.map((t: any) => t.name)).toContain('users');
    const sql = diff.ddl.join('\n');
    expect(sql).toContain('CREATE TABLE "orders"');
    expect(sql).toContain('DROP TABLE "legacy"');
    expect(sql).toContain('"email"');

    const same: any = await handle('/api/database/compareSchemas', {
      source: { id: 'c1', database: 'main' },
      target: { id: 'c1', database: 'main' },
    });
    expect(same.ddl).toEqual([]);
  });

  it('拒绝文档数据库（MongoDB）的结构对比', async () => {
    const conns = JSON.parse(fs.readFileSync(path.join(tmp, 'connections.json'), 'utf8'));
    conns.push({ id: 'm1', name: 'mongo', type: 'mongodb', options: {} });
    fs.writeFileSync(path.join(tmp, 'connections.json'), JSON.stringify(conns));
    await expect(handle('/api/database/compareSchemas', {
      source: { id: 'm1', database: 'shop' },
      target: { id: 'c2', database: 'main' },
    })).rejects.toThrow('文档数据库');
  });

  it('远程代理复合 id 剥离前缀后转发，且拒绝一端本地一端远程', async () => {
    let received: any;
    const server = http.createServer((req, res) => {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        received = JSON.parse(buf || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ret: 0, data: { addedTables: [], droppedTables: [], modifiedTables: [], ddl: [] } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    try {
      const conns = JSON.parse(fs.readFileSync(path.join(tmp, 'connections.json'), 'utf8'));
      conns.push({ id: 'p1', name: 'proxy', type: 'remote', options: { remoteUrl: `http://127.0.0.1:${port}` } });
      fs.writeFileSync(path.join(tmp, 'connections.json'), JSON.stringify(conns));
      const diff: any = await handle('/api/database/compareSchemas', {
        source: { id: 'p1::c1', database: 'main' },
        target: { id: 'p1::c2', database: 'main' },
      });
      expect(diff.ddl).toEqual([]);
      expect(received.source.id).toBe('c1');
      expect(received.target.id).toBe('c2');
      await expect(handle('/api/database/compareSchemas', {
        source: { id: 'c1', database: 'main' },
        target: { id: 'p1::c2', database: 'main' },
      })).rejects.toThrow('不支持一端本地');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
