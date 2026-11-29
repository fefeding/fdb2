/*
 * 数据库支持端到端验证脚本
 * 直接复用 dist/server 编译产物里的 ConnectionService + DatabaseService（即应用真实代码路径），
 * 对每个数据库类型跑完整链路（调用方式与 server/index.ts 路由一致）：
 *   建连 -> getDatabases -> getTables -> 建表 -> getColumns -> 插入 -> 查数据
 *   -> 改表/校验 -> 导出schema -> 删表
 *
 * 关系型（postgres/cockroachdb/oracle/mssql/sqlite/clickhouse）走 DDL spec 建表/改表 + SQL 查询；
 * MongoDB 走服务自身的集合方法（文档库无 SQL DDL）。
 *
 * 用法:
 *   DB_TOOL_DATA_DIR=/tmp/dbtool-verify node scripts/verify-db-support.cjs [type ...]
 *   type ∈ postgres cockroachdb oracle mssql mongodb clickhouse sqlite
 *   VERIFY_SKIP_TYPES=clickhouse 可从默认列表跳过指定类型（无数据库服务的环境使用）
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');

const dataDir = process.env.DB_TOOL_DATA_DIR || path.join(os.tmpdir(), 'dbtool-verify-' + Date.now());
process.env.DB_TOOL_DATA_DIR = dataDir;
fs.mkdirSync(dataDir, { recursive: true });

const { ConnectionService } = require(path.join(__dirname, '..', 'dist', 'server', 'service', 'connection.service.js'));
const { DatabaseService } = require(path.join(__dirname, '..', 'dist', 'server', 'service', 'database', 'database.service.js'));

const CONN = {
  postgres: { type: 'postgres', host: '127.0.0.1', port: 15432, username: 'postgres', password: 'postgres', database: 'testdb', options: {} },
  cockroachdb: { type: 'cockroachdb', host: '127.0.0.1', port: 26257, username: 'root', password: '', database: 'defaultdb', options: {} },
  oracle: { type: 'oracle', host: '127.0.0.1', port: 11521, username: 'system', password: 'oracle', database: 'freepdb1', options: {} },
  mssql: { type: 'mssql', host: '127.0.0.1', port: 11433, username: 'sa', password: 'YourStrong!Passw0rd', database: 'master', options: {} },
  mongodb: { type: 'mongodb', host: '127.0.0.1', port: 27017, username: '', password: '', database: 'testdb', options: {} },
  clickhouse: { type: 'clickhouse', host: '127.0.0.1', port: 18123, username: 'default', password: '', database: 'default', options: {} },
  sqlite: { type: 'sqlite', host: '', port: null, username: '', password: '', database: path.join(dataDir, 'verify.db'), options: {} }
};

const TABLE = 'verify_tbl';

let passCount = 0;
let failCount = 0;

function specBase() {
  return {
    name: TABLE, comment: 'verify table',
    columns: [
      { name: 'id', type: 'INT', nullable: false, hasDefault: false, autoIncrement: true },
      { name: 'name', type: 'VARCHAR', length: 100, nullable: true, hasDefault: false },
      { name: 'age', type: 'INT', nullable: true, hasDefault: false }
    ],
    primaryKey: ['id']
  };
}
function specAltered() {
  const s = specBase();
  s.columns.push({ name: 'email', type: 'VARCHAR', length: 200, nullable: true, hasDefault: false });
  return s;
}

function step(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(r => { passCount += 1; console.log(`  [PASS] ${name}`); return r; })
    .catch(e => {
      failCount += 1;
      const msg = e && e.message ? e.message.split('\n')[0] : String(e);
      console.log(`  [FAIL] ${name} -> ${msg}`);
      return { __error: msg };
    });
}

async function runType(type) {
  const cfg = CONN[type];
  if (!cfg) { failCount += 1; console.log(`未知类型: ${type}`); return; }
  const isMongo = type === 'mongodb';
  console.log(`\n==================== ${type} ====================`);
  const connService = new ConnectionService();
  await connService.init();
  const dispatcher = new DatabaseService();
  dispatcher.connectionService = connService;

  const baseOf = async (database) => {
    const ds = await connService.getActiveConnection(id, database);
    return { ds, base: dispatcher['getDatabaseService'](ds.options.type) };
  };

  const conn = await connService.addConnection({ ...cfg, name: 'verify_' + type, enabled: true });
  const id = conn.id;
  const db = cfg.database;

  await step('testConnection', async () => {
    const ok = await connService.testConnection(conn);
    if (!ok) throw new Error('连接测试失败');
  });

  await step('getDatabases', async () => {
    const list = await dispatcher.getDatabases(id);
    if (!Array.isArray(list)) throw new Error('返回非数组');
    return list;
  });

  await step('getTables(初始)', async () => {
    const list = await dispatcher.getTables(id, db);
    if (!Array.isArray(list)) throw new Error('返回非数组');
    return list;
  });

  await step('checkDatabaseHealth', async () => {
    const report = await dispatcher.checkDatabaseHealth(id, db);
    if (!report || !Array.isArray(report.checks) || report.checks.length === 0) {
      throw new Error('健康检查报告为空');
    }
    const connectivity = report.checks.find(c => c.checkKey === 'connectivity');
    if (!connectivity || connectivity.status !== 'healthy') {
      throw new Error('健康检查连通性失败: ' + (connectivity?.detail?.reason || 'unknown'));
    }
    if (Number(report.summary?.error || 0) > 0) {
      const failed = report.checks.filter(c => c.status === 'error').map(c => c.checkKey).join(', ');
      throw new Error('健康检查存在失败项: ' + failed);
    }
    return { dialect: report.dialect, mode: report.mode, summary: report.summary };
  });

  await step('explainQuery', async () => {
    const result = await dispatcher.explainQuery(id, 'SELECT 1', db);
    if (!result || typeof result.supported !== 'boolean') throw new Error('执行计划返回结构无效');
    if (result.supported && !result.explainSql) throw new Error('支持执行计划但未返回实际语句');
    return { dialect: result.dialect, supported: result.supported, reason: result.reason };
  });

  await step('getResourceMetrics', async () => {
    const metrics = await dispatcher.getResourceMetrics(id, db);
    if (!metrics || !metrics.activeConnections || !metrics.databaseSizeBytes) {
      throw new Error('资源指标返回结构无效');
    }
    return { dialect: metrics.dialect, active: metrics.activeConnections.supported, size: metrics.databaseSizeBytes.supported };
  });

  // 清理残留
  await (async () => {
    try { const { ds, base } = await baseOf(db); await base.dropTable(ds, db, TABLE); } catch (e) { /* ignore */ }
  })();

  if (isMongo) {
    await step('createTable(集合)', async () => {
      const { ds, base } = await baseOf(db);
      await base.createTable(ds, db, specBase());
    });
    await step('getTables(建表后含 verify_tbl)', async () => {
      const list = await dispatcher.getTables(id, db);
      const found = list.some(t => String(t.name).toLowerCase() === TABLE.toLowerCase());
      if (!found) throw new Error('建表后未找到 ' + TABLE);
      return list;
    });
    await step('insertData', async () => {
      const { ds, base } = await baseOf(db);
      await base.insertData(ds, db, TABLE, { name: 'alice', age: 30 });
      await base.insertData(ds, db, TABLE, { name: 'bob', age: 25 });
    });
    await step('getTableData(原生find)', async () => {
      const { ds } = await baseOf(db);
      const docs = await ds.driver.queryRunner.databaseConnection.db(db).collection(TABLE).find().toArray();
      if (!Array.isArray(docs) || docs.length < 2) throw new Error('数据行不足');
      return docs;
    });
    await step('getColumns(插入后)', async () => {
      const { ds, base } = await baseOf(db);
      const cols = await base.getColumns(ds, db, TABLE);
      if (!Array.isArray(cols) || cols.length < 3) throw new Error('列数不足: ' + (cols && cols.length));
      return cols.map(c => c.name + ':' + c.type);
    });
    await step('exportSchema', async () => {
      const s = await dispatcher.exportSchema(id, db);
      if (!s || !s.trim()) throw new Error('schema 为空');
      return s;
    });
    const IDX_NAME = 'idx_verify_name';
    const IDX_KEYS = { name: 1 };

    await step('createIndex', async () => {
      const { ds, base } = await baseOf(db);
      const name = await base.createIndex(ds, db, TABLE, IDX_KEYS, { name: IDX_NAME });
      if (name !== IDX_NAME) throw new Error('createIndex 返回索引名不符: ' + name);
      return name;
    });
    await step('getIndexes(建索引后)', async () => {
      const { ds, base } = await baseOf(db);
      const indexes = await base.getIndexes(ds, db, TABLE);
      const idx = indexes.find(i => i.name === IDX_NAME);
      if (!idx) throw new Error('未找到索引 ' + IDX_NAME);
      if (!Array.isArray(idx.columns) || !idx.columns.includes('name')) {
        throw new Error('索引列不符: ' + JSON.stringify(idx.columns));
      }
      return indexes;
    });
    await step('createIndex(重复创建幂等)', async () => {
      const { ds, base } = await baseOf(db);
      const name = await base.createIndex(ds, db, TABLE, IDX_KEYS, { name: IDX_NAME });
      if (name !== IDX_NAME) throw new Error('重复创建返回的索引名变化: ' + name);
      const indexes = await base.getIndexes(ds, db, TABLE);
      const dup = indexes.filter(i => i.name === IDX_NAME);
      if (dup.length !== 1) throw new Error('重复创建后出现重复索引: ' + dup.length);
      return indexes;
    });
    await step('aggregate($match/$group)', async () => {
      const { ds, base } = await baseOf(db);
      const rows = await base.aggregate(ds, db, TABLE, [
        { $match: { age: { $gt: 25 } } },
        { $group: { _id: null, count: { $sum: 1 }, totalAge: { $sum: '$age' } } }
      ]);
      if (!Array.isArray(rows) || rows.length !== 1) throw new Error('聚合结果行数不符: ' + JSON.stringify(rows));
      if (rows[0].count !== 1 || rows[0].totalAge !== 30) {
        throw new Error('$match/$group 结果不符: ' + JSON.stringify(rows[0]));
      }
      return rows;
    });
    await step('dropIndex', async () => {
      const { ds, base } = await baseOf(db);
      await base.dropIndex(ds, db, TABLE, IDX_NAME);
      const indexes = await base.getIndexes(ds, db, TABLE);
      if (indexes.some(i => i.name === IDX_NAME)) throw new Error('索引未删除: ' + IDX_NAME);
      if (!indexes.some(i => i.name === '_id_')) throw new Error('默认 _id_ 索引被误删');
      return indexes;
    });
    await step('dropTable(清理)', async () => {
      const { ds, base } = await baseOf(db);
      await base.dropTable(ds, db, TABLE);
    });
  } else {
    await step('previewCreateTable', async () => {
      const p = await dispatcher.previewCreateTable(id, db, specBase());
      if (!p.preview || !p.preview.trim()) throw new Error('预览为空');
      return p.preview;
    });

    await step('executeCreateTable', async () => {
      const r = await dispatcher.executeCreateTable(id, db, specBase());
      if (!r.statements || r.statements.length === 0) throw new Error('未生成建表语句');
      return r.statements;
    });

    await step('getTables(建表后含 verify_tbl)', async () => {
      const list = await dispatcher.getTables(id, db);
      const found = list.some(t => String(t.name).toLowerCase() === TABLE.toLowerCase());
      if (!found) throw new Error('建表后未找到 ' + TABLE);
      return list;
    });

    await step('getColumns', async () => {
      const { ds, base } = await baseOf(db);
      const cols = await base.getColumns(ds, db, TABLE);
      if (!Array.isArray(cols) || cols.length < 3) throw new Error('列数不足: ' + (cols && cols.length));
      return cols.map(c => c.name + ':' + c.type);
    });

    await step('insertData', async () => {
      const { ds, base } = await baseOf(db);
      const cols = await base.getColumns(ds, db, TABLE);
      const ins = (data) => {
        const names = cols.filter(c => !c.isAutoIncrement).map(c => base['quoteIdentifier'](c.name));
        const vals = cols.filter(c => !c.isAutoIncrement).map(c => data[c.name] === undefined ? 'NULL' : (typeof data[c.name] === 'string' ? `'${String(data[c.name]).replace(/'/g, "''")}'` : String(data[c.name])));
        return `INSERT INTO ${base['quoteIdentifier'](TABLE)} (${names.join(',')}) VALUES (${vals.join(',')})`;
      };
      await dispatcher.executeQuery(id, ins({ name: 'alice', age: 30 }), db);
      await dispatcher.executeQuery(id, ins({ name: 'bob', age: 25 }), db);
    });

    await step('getTableData', async () => {
      const r = await dispatcher.getTableData(id, db, TABLE, 1, 100);
      if (!r || !Array.isArray(r.data) || r.data.length < 2) throw new Error('数据行不足');
      return r.data;
    });

    await step('executeQuery(SELECT COUNT)', async () => {
      const { base } = await baseOf(db);
      const r = await dispatcher.executeQuery(id, `SELECT COUNT(*) AS c FROM ${base['quoteIdentifier'](TABLE)}`, db);
      return r;
    });

    await step('previewAlterTable(加 email 列)', async () => {
      const p = await dispatcher.previewAlterTable(id, db, TABLE, specAltered());
      if (!p.preview || !p.preview.trim()) throw new Error('预览为空');
      return p.preview;
    });

    await step('executeAlterTable(加 email 列)', async () => {
      const r = await dispatcher.executeAlterTable(id, db, TABLE, specAltered());
      if (!r.statements || r.statements.length === 0) throw new Error('未生成改表语句');
      return r.statements;
    });

    await step('getColumns(改表后含 email)', async () => {
      const { ds, base } = await baseOf(db);
      const cols = await base.getColumns(ds, db, TABLE);
      const hasEmail = cols.some(c => String(c.name).toLowerCase() === 'email');
      if (!hasEmail) throw new Error('改表后未找到 email 列');
      return cols.map(c => c.name);
    });

    await step('exportSchema', async () => {
      const s = await dispatcher.exportSchema(id, db);
      if (!s || !s.trim()) throw new Error('schema 为空');
      return s;
    });

    await step('dropTable(清理)', async () => {
      const { ds, base } = await baseOf(db);
      await base.dropTable(ds, db, TABLE);
    });
  }

  try { await connService.closeAllConnections(); } catch (e) { /* ignore */ }
}

(async () => {
  const args = process.argv.slice(2);
  const DEFAULT_TYPES = ['postgres', 'cockroachdb', 'oracle', 'mssql', 'mongodb', 'clickhouse', 'sqlite'];
  const skipTypes = new Set((process.env.VERIFY_SKIP_TYPES || '').split(',').map(s => s.trim()).filter(Boolean));
  const types = args.length ? args : DEFAULT_TYPES.filter(t => !skipTypes.has(t));
  console.log('数据目录:', dataDir);
  for (const t of types) { await runType(t); }
  console.log(`\n==================== 完成: ${passCount} PASS, ${failCount} FAIL ====================`);
  process.exit(failCount ? 1 : 0);
})().catch(e => { console.error('harness 崩溃:', e); process.exit(1); });
