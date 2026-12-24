// 构建脚本：将扩展宿主（含 db_tool/server 后端）打包为 CJS，供 VSCode 扩展宿主加载。
//
// 用法：
//   node esbuild.js              单次构建（npm run compile）
//   node esbuild.js --watch      持续构建（npm run watch）
//   node esbuild.js --production 生产构建（npm run vscode:prepublish）
//
// 说明：
//  - 后端 server/（TypeORM + 各数据库方言服务）直接被宿主打包复用，无需起 HTTP 服务。
//  - 纯 JS 依赖（typeorm / mysql2 / pg / mongodb 等）一并打包进 dist/extension.js。
//  - 原生模块保持 external，运行时从本扩展的 node_modules 加载：
//    oracledb 用 N-API 且随包附带各平台二进制，生产构建会复制进 VSIX；
//    SQLite 在 VSCode 宿主走内置 node:sqlite，不需要原生绑定。
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

// 生产打包时，原生驱动是 external，必须物理放进扩展目录才能被 vsce 收录。
// 仓库用 pnpm，根 node_modules/<pkg> 只是指向 .pnpm store 的软链，
// 因此这里 realpath 后整目录复制，避免 VSIX 里只剩一条断裂的软链。
// 只复制 Oracle：oracledb 用 N-API 且自带各平台预编译二进制，无额外运行时依赖。
// 其它 optional 原生模块（sqlite3 / better-sqlite3 / @sap/hana-client）若整体复制，
// vsce 的 npm list --production 会因它们的传递依赖缺失而拒绝打包；SQLite 已由
// node:sqlite 兜底，不需要它们。
const EXTERNAL_NATIVE_DRIVERS = ['oracledb'];

function copyNativeDrivers() {
  const projectRoot = path.resolve(__dirname, '..', '..');
  for (const name of EXTERNAL_NATIVE_DRIVERS) {
    const local = path.join(__dirname, 'node_modules', name);
    const fromRoot = path.join(projectRoot, 'node_modules', name);
    const source = fs.existsSync(local) ? local : fs.existsSync(fromRoot) ? fromRoot : undefined;
    if (!source) continue;

    const realSource = fs.realpathSync(source);
    const target = path.join(__dirname, 'node_modules', name);
    if (realSource === path.resolve(target)) continue;
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(realSource, target, { recursive: true });
    console.log(`[esbuild] packaged native driver: ${name} -> ${target}`);
  }
}

async function build() {
  const base = {
    bundle: true,
    sourcemap: !production,
    minify: production,
    logLevel: 'info',
    legalComments: 'none'
  };

  const ctx = await esbuild.context({
    ...base,
    entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
    outfile: path.join(__dirname, 'dist', 'extension.js'),
    external: [
      'vscode',
      // 原生模块：运行时从 node_modules 加载，不能打包
      'oracledb',
      'better-sqlite3',
      'sqlite3',
      '@sap/hana-client'
    ],
    banner: {
      js: "try { require('reflect-metadata'); } catch (e) {}"
    },
    format: 'cjs',
    platform: 'node',
    target: 'node16'
  });

  // MCP stdio 入口：供 CodeBuddy / 其它支持 MCP 的 AI 编辑器拉起，
  // 直接复用 db_tool 的 handleDatabaseRoutes 分析已添加到对话的库/表。
  const mcp = await esbuild.context({
    ...base,
    entryPoints: [path.join(__dirname, 'src', 'mcp-entry.ts')],
    outfile: path.join(__dirname, 'dist', 'mcp.js'),
    external: [
      'oracledb',
      'better-sqlite3',
      'sqlite3',
      '@sap/hana-client'
    ],
    banner: {
      js: "try { require('reflect-metadata'); } catch (e) {}"
    },
    format: 'cjs',
    platform: 'node',
    target: 'node16'
  });

  if (watch) {
    await Promise.all([ctx.watch(), mcp.watch()]);
    console.log('[esbuild] watching for changes… (press Ctrl+C to stop)');
    console.log('[esbuild] 调试：在 VSCode 中按 F5 选择 "Run Extension (watch)"；');
    console.log('[esbuild] 改代码后在扩展开发宿主窗口按 Ctrl/Cmd+R 刷新即可生效。');
    return;
  }

  await Promise.all([ctx.rebuild(), mcp.rebuild()]);
  await Promise.all([ctx.dispose(), mcp.dispose()]);
  if (production) copyNativeDrivers();
  console.log('[esbuild] build complete.');
}

build().catch((e) => {
  console.error(e);
  process.exit(1);
});
