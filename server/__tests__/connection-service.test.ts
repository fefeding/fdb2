import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ConnectionService } from '../service/connection.service';
import { getDataPath } from '../utils/data-dir';

function connection(overrides: Record<string, any> = {}): any {
  return {
    name: 'local',
    type: 'mysql',
    host: 'localhost',
    port: 3306,
    username: 'root',
    password: 'secret',
    database: 'app',
    ...overrides
  };
}

describe('ConnectionService - 配置读写', () => {
  let tempDir = '';
  let previousDataDir: string | undefined;
  let service: ConnectionService;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdb2-connections-'));
    previousDataDir = process.env.DB_TOOL_DATA_DIR;
    process.env.DB_TOOL_DATA_DIR = tempDir;
    service = new ConnectionService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (previousDataDir === undefined) delete process.env.DB_TOOL_DATA_DIR;
    else process.env.DB_TOOL_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('新增连接分配 id 与时间戳，默认启用', async () => {
    const added = await service.addConnection(connection());
    expect(added.id).toBeTruthy();
    expect(added.enabled).toBe(true);
    expect(added.createdAt).toBeInstanceOf(Date);
    expect(added.updatedAt).toBeInstanceOf(Date);
    expect(await service.getConnectionById(added.id)).toMatchObject({ name: 'local' });
  });

  it('拒绝重名连接', async () => {
    await service.addConnection(connection());
    await expect(service.addConnection(connection())).rejects.toThrow('连接名称已存在');
  });

  it('更新时校验 id 与名称唯一性，空密码不覆盖已保存密码', async () => {
    const first = await service.addConnection(connection());
    const second = await service.addConnection(connection({ name: 'other', type: 'sqlite' }));

    await expect(service.updateConnection('missing', { name: 'x' })).rejects.toThrow('连接配置不存在');
    await expect(service.updateConnection(first.id, { name: 'other' })).rejects.toThrow('连接名称已存在');

    const updated = await service.updateConnection(first.id, { password: '', host: 'remote' });
    expect(updated.password).toBe('secret');
    expect(updated.host).toBe('remote');
    expect(second.password).toBe('secret');
  });

  it('删除连接时移除配置并关闭活跃连接', async () => {
    const added = await service.addConnection(connection());
    const destroy = vi.fn(async () => {});
    (service as any).activeConnections.set(added.id, { destroy });

    await service.deleteConnection(added.id);

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(await service.getConnectionById(added.id)).toBeNull();
    await expect(service.deleteConnection('missing')).rejects.toThrow('连接配置不存在');
  });

  it('配置文件缺失或损坏时返回空列表', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await service.getAllConnections()).toEqual([]);

    fs.writeFileSync(getDataPath('connections.json'), '{broken');
    expect(await service.getAllConnections()).toEqual([]);
  });

  it('配置文件权限收紧为 0600', async () => {
    await service.addConnection(connection());
    const mode = fs.statSync(getDataPath('connections.json')).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe('ConnectionService - TypeORM 选项生成', () => {
  let service: ConnectionService;

  beforeEach(() => {
    service = new ConnectionService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('MySQL 强制 mysql2 驱动并合并 extra，避免覆盖 multipleStatements', () => {
    const options: any = (service as any).getTypeORMOptions(
      connection({ options: { extra: { multipleStatements: false, connectionLimit: 20 } } })
    );
    expect(options.connectorPackage).toBe('mysql2');
    expect(options.extra).toEqual({ multipleStatements: false, connectionLimit: 20 });
  });

  it('MySQL 默认开启 multipleStatements 且限制单池连接数', () => {
    const options: any = (service as any).getTypeORMOptions(connection());
    expect(options.extra).toMatchObject({ multipleStatements: true, connectionLimit: 5 });
  });

  it('MongoDB 保留 url，不注入驱动专属字段', () => {
    const options: any = (service as any).getTypeORMOptions(
      connection({ type: 'mongodb', options: { url: 'mongodb://host:27017' } })
    );
    expect(options.url).toBe('mongodb://host:27017');
    expect(options).not.toHaveProperty('connectorPackage');
    expect(options).not.toHaveProperty('extra');
  });

  it('SQLite 走 better-sqlite3 并清除无用的连接字段', () => {
    const options: any = (service as any).getTypeORMOptions(connection({ type: 'sqlite' }));
    expect(options.type).toBe('better-sqlite3');
    expect(options.driver).toBeTruthy();
    expect(options.database).toBe('app');
    expect(options.host).toBeUndefined();
    expect(options.port).toBeUndefined();
    expect(options.username).toBeUndefined();
    expect(options.password).toBeUndefined();
  });

  it('PostgreSQL 用 max 限制池大小，Oracle 生成 connectString，MSSQL 开启证书信任', () => {
    const pg: any = (service as any).getTypeORMOptions(connection({ type: 'postgres' }));
    expect(pg.extra.max).toBe(5);

    const oracle: any = (service as any).getTypeORMOptions(connection({ type: 'oracle' }));
    expect(oracle.connectString).toBe('localhost:3306/app');
    expect(oracle.host).toBeUndefined();

    const mssql: any = (service as any).getTypeORMOptions(connection({ type: 'mssql' }));
    expect(mssql.options).toEqual({ encrypt: false, trustServerCertificate: true });
  });

  it('SAP 驱动缺失时给出安装提示', () => {
    let installed = true;
    try {
      require.resolve('@sap/hana-client');
    } catch {
      installed = false;
    }
    if (installed) return;
    expect(() => (service as any).assertDriverAvailable('sap-hana')).toThrow(
      /npm install @sap\/hana-client/
    );
  });
});

describe('ConnectionService - 连接池缓存', () => {
  let service: ConnectionService;

  beforeEach(() => {
    service = new ConnectionService();
    vi.spyOn(service as any, 'getConnectionById').mockResolvedValue(connection());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('同一 key 的并发请求共享一次建连', async () => {
    const create = vi.spyOn(service as any, 'createAndCacheConnection').mockImplementation(async (key: string) => ({
      key,
      isInitialized: true,
      destroy: vi.fn()
    }));

    const [first, second] = await Promise.all([
      service.getActiveConnection('c1', 'db'),
      service.getActiveConnection('c1', 'db')
    ]);

    expect(create).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
  });

  it('缓存命中直接复用，失效连接销毁后重建', async () => {
    const stale = { isInitialized: false, destroy: vi.fn(async () => {}) };
    (service as any).activeConnections.set('c1', stale);
    const fresh = { isInitialized: true, destroy: vi.fn(async () => {}) };
    const create = vi
      .spyOn(service as any, 'createAndCacheConnection')
      .mockImplementation(async (key: string) => {
        (service as any).activeConnections.set(key, fresh);
        return fresh;
      });

    await expect(service.getActiveConnection('c1')).resolves.toBe(fresh);
    expect(stale.destroy).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);

    await expect(service.getActiveConnection('c1')).resolves.toBe(fresh);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('超过 8 个缓存时按 LRU 淘汰并销毁最旧连接', async () => {
    const created: any[] = [];
    vi.spyOn(service as any, 'createTypeORMDataSource').mockImplementation(async () => {
      const ds = { isInitialized: true, destroy: vi.fn(async () => {}) };
      created.push(ds);
      return ds;
    });

    for (let i = 0; i < 9; i++) await service.getActiveConnection('c1', `db${i}`);

    expect((service as any).activeConnections.size).toBe(8);
    expect(created[0].destroy).toHaveBeenCalledTimes(1);
    expect(created[8].destroy).not.toHaveBeenCalled();
  });

  it('Oracle/SQLite 不把运行时 database 当作连接库名覆盖', async () => {
    for (const type of ['oracle', 'sqlite']) {
      const local = new ConnectionService();
      vi.spyOn(local as any, 'getConnectionById').mockResolvedValue(connection({ type, database: 'original' }));
      const create = vi.spyOn(local as any, 'createTypeORMDataSource').mockResolvedValue({
        isInitialized: true,
        destroy: vi.fn()
      });

      await local.getActiveConnection('c1', 'schema_name');

      expect((create.mock.calls[0][0] as any).database).toBe('original');
    }
  });

  it('closeAllConnectionsForId 只关闭该连接及其实例库，不影响其他连接', async () => {
    const targets = ['c1', 'c1_db1', 'c2', 'c10'];
    const destroyed: string[] = [];
    for (const key of targets) {
      (service as any).activeConnections.set(key, {
        destroy: async () => void destroyed.push(key)
      });
    }

    await service.closeAllConnectionsForId('c1');

    expect(destroyed.sort()).toEqual(['c1', 'c1_db1']);
    expect([...(service as any).activeConnections.keys()].sort()).toEqual(['c10', 'c2']);
  });
});
