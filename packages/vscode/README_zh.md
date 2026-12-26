# Database Tool (fdb2) — VS Code 数据库客户端与 SQL 编辑器

[English](README.md) | 中文

**免费开源的 VS Code 数据库客户端，支持与 AI 对话联动分析数据。** 可连接 MySQL、PostgreSQL、SQLite、SQL Server、MongoDB、Oracle、ClickHouse、CockroachDB 和 SAP HANA；无需离开 VSCode 即可浏览库表结构、执行 SQL 查询、编辑表数据并导出 CSV，**还能一键把连接 / 库 / 表加入 AI 对话，让 AI 按需调用工具读取真实结构与数据并直接查询分析**。一个扩展替代每种数据库各装一个客户端，是 DBeaver、Navicat 等独立工具的轻量级替代品。

![Database Tool (fdb2) 在 VS Code 中的数据库浏览器与 SQL 编辑器](https://raw.githubusercontent.com/fefeding/fdb2/main/public/fdb2.png)

- **SQL 编辑器 + 数据库浏览器合二为一** —— 原生活动栏树（连接 → 数据库 → 表 → 列）加完整工作台 webview。
- **一个客户端支持 9+ 数据库** —— 关系型与 NoSQL，见下方支持列表。
- **不只是查询控制台，而是数据表格** —— 分页、排序、WHERE 过滤、行增删改与 CSV 导出。
- **AI 联动分析数据** —— 一键把连接 / 库 / 一个或多个表加入 AI 对话，AI 按需调用只读工具获取真实表结构与数据并进一步查数（官方 VSCode 原生 LM 工具，CodeBuddy 等走 MCP），严格限定在已添加引用范围内。
- **免费且开源** —— MIT 许可；连接配置保存在本机 `~/.fdb2/connections.json`。
- **与桌面端互通** —— 相同的 `fdb2` UI 和连接配置也提供 [桌面应用 / CLI](https://github.com/fefeding/fdb2#readme)，支持 Windows、macOS 和 Linux。

---

## ✨ 功能特性

- **连接管理** —— 在活动栏的 **Database Tool** 视图中添加 / 编辑 / 删除 / 测试连接。连接配置与桌面端 `fdb2` 共用 `~/.fdb2/connections.json`（可通过 `dbtool.dataDir` 设置覆盖）。
- **远程代理连接** —— 通过 HTTP 指向远程 `fdb2` 服务，即使数据库在本机不可达也能访问其暴露的所有连接（见下方 *通过远程服务连接*）。
- **对象浏览器树** —— 原生 VSCode 树：**连接 → 数据库 → 表 → 列**。点击任意节点打开对应面板。
- **按连接分标签页** —— 点击**同一个**连接（或其数据库 / 表）复用同一个编辑器标签页；点击**不同**连接则打开新标签页，方便对比多个数据库。
- **SQL 查询** —— 独立查询面板，可执行任意 SQL 并以可排序、分页的表格展示结果（`Ctrl/Cmd+Enter` 执行）。
- **数据浏览与编辑** —— 分页表格数据，支持 WHERE 过滤、行插入 / 编辑 / 删除和 CSV 导出。
- **表结构** —— 查看列、类型、可空性、默认值、主键、注释，以及索引、外键和关系。
- **⭐ AI 联动（添加到 AI 对话）** —— 一键把整个连接、某个库或单 / 多个表加入 AI 对话框（引用 chip / `@Database` 上下文），并暴露 7 个只读 `dbtool_*` 工具，让 AI 按需读取表结构、样例数据并执行只读 SQL / MongoDB 聚合完成数据分析；仅能访问已添加的引用，不泄露凭据。
- **支持 9+ 数据库** —— 一个客户端覆盖 9 种以上引擎，见下表。

---

## 🗄️ 一个客户端支持 9+ 数据库

| 数据库 | 驱动 | 说明 |
| --- | --- | --- |
| MySQL（MariaDB / TiDB 走 MySQL 协议） | 纯 JS | 开箱即用 |
| PostgreSQL、CockroachDB | 纯 JS | 开箱即用 |
| SQL Server (MSSQL) | 纯 JS | 开箱即用 |
| MongoDB（NoSQL / 文档数据库） | 纯 JS | 开箱即用 |
| ClickHouse | HTTP，纯 JS | 默认端口 `8123`，Basic 认证 |
| SQLite（`.db` / `.sqlite`） | 内置 / 原生 | Node 的 `node:sqlite`（回退）、`better-sqlite3` |
| Oracle | N-API 原生 | `oracledb`（已打包进 VSIX） |
| SAP HANA | 原生 | `@sap/hana-client`（实验性） |

已发布的扩展中 Oracle 和 SQLite 开箱即用；SAP HANA 仍需原生驱动 —— 见下方 *原生驱动*。

---

## 📥 安装

### 从 Marketplace 安装（推荐）
[从 VS Code Marketplace 安装](https://marketplace.visualstudio.com/items?itemName=fefeding.vscode-fdb2)，或在 VSCode 扩展视图（`Ctrl/Cmd+Shift+X`）搜索 **"Database Client (fdb2)"** 并点击 **Install**。该扩展也发布在 Open VSX，供 VS Code 分支版本使用。

从源码构建？见文末 *贡献指南*。

---

## 🚀 快速开始

### 1. 打开 Database Tool 视图
点击活动栏（左侧）的 **Database Tool** 图标。如果没看到，打开命令面板（`Ctrl/Cmd+Shift+P`）运行 **`Database Tool: Add Connection`** —— 会自动显示该视图。

树初始为空，显示欢迎语：*"No database connections yet."* 以及 **Add Connection** 按钮。
你也可以通过树的 **Collapse All** 操作折叠 / 展开全部节点。

### 2. 添加连接
有三种方式打开 **Add Connection** 表单：
- 点击 Database Tool 视图顶部的 **`+`** 按钮。
- 右键树空白处选择 **Add Connection**。
- 从命令面板运行 **`Database Tool: Add Connection`**。

填写：
| 字段 | 说明 |
| --- | --- |
| Name | 友好名称（显示在树和标签页标题）。 |
| Type | `mysql`、`postgres`、`sqlserver`、`sqlite`、`oracle`、`mongodb`、`clickhouse`、`cockroachdb`、`sap`、`remote` … |
| Host / Port | 服务器地址（基于文件的 SQLite 忽略此项）。 |
| User / Password | 凭据。 |
| Database | 可选的默认数据库。 |
| (SQLite) File | `.db` / `.sqlite` 文件的绝对路径。 |
| (ClickHouse) Auth | 使用 HTTP 接口（默认端口 `8123`）+ Basic 认证，默认用户 `default`。 |
| (remote) Service URL | 远程 `fdb2` 服务的基础 URL，例如 `http://10.0.0.5:9800` —— 服务**根路径**，不带 `/api` 后缀。 |
| (remote) Access Token | 可选。仅当远程服务启用了 `DB_TOOL_REMOTE_TOKEN` 时需要。 |

然后点击 **Save**。连接会出现在树中，表单面板关闭。

> 💡 连接保存在 `~/.fdb2/connections.json`，默认与桌面端 `fdb2` 应用**共享**。

### 2b. 通过远程服务连接（HTTP 代理）

如果数据库**在本机不可达**（公司 VPN、私有子网、跳板机等），可在能访问该数据库的机器上运行 `fdb2`，让扩展通过 HTTP 与它通信：

1. **在能访问数据库的机器上** —— 启动服务并确保本机可访问：
   ```bash
   fdb2 start -p 9800
   # 然后在浏览器打开 http://<远程ip>:9800 确认
   ```
2. **在该远程服务上** —— 按常规添加真实数据库连接。
3. **在扩展里** —— *Add Connection* → **Type: `remote`** → 填写 **Service URL**（若远程服务要求则填 **Access Token**）→ **Save**。

远程服务的连接随后会合并进本地连接列表，所有操作（结构浏览、SQL、DDL、数据增删改查、导出，以及编辑 / 删除连接配置）都会转发到远程服务执行。远程数据库密码只保留在远程服务端，绝不下发到本客户端。

> 🔒 要保护远程服务，用 `DB_TOOL_REMOTE_TOKEN=<secret>` 启动它；之后它会拒绝不带匹配 `x-db-tool-token` 头的 HTTP 请求。把同样的值填入代理连接的 **Access Token** 字段。令牌**只在远程服务端设置** —— 本地设置会把自己客户端锁在外面。该校验只作用于 HTTP 入口；扩展宿主内的进程调用不受影响。可用 `fdb2 token set <secret>` 持久化令牌，这样 `fdb2 start` 会自动应用（`fdb2 token get` 查看）。

> ℹ️ 代理只有一层（`A → B → C` 不支持），且远程服务必须能从本机访问。

### 3. 测试连接
右键连接 → **Test Connection**（或使用内联 `✓` 操作），会弹出成功 / 错误提示。

### 4. 浏览结构
展开连接查看**数据库**，展开数据库查看**表**，展开表查看**列**。每一层都从实时数据库懒加载。

### 5. 打开工作台（内容区）
点击 **连接 / 数据库 / 表** 节点（或使用内联 `$(database)` / `$(table)` 操作）在右侧打开 **工作台** webview：
- **连接节点** → 连接概览：快捷操作、数据库列表，以及 *Databases / SQL Query* 标签页。
- **数据库节点** → 数据库详情：表、视图、存储过程，以及结构标签页。
- **表节点** → 表详情：*Data / Structure / Indexes / Relationships / SQL* 标签页。

webview 内的左侧树在编辑器中已隐藏 —— 所有导航都由**原生活动栏树**驱动，它是唯一的数据源。

### 6. 标签页行为（重要）
- 点击**同一个**连接（或其任意数据库 / 表）会停留在**同一个编辑器标签页**；标签标题随之更新，例如 `server.jm47.com · db_account · users`。
- 点击**不同**连接会打开**新编辑器标签页**。随时可关闭标签页；重新打开该连接会创建一个全新标签页（不会冲突）。

### 7. 操作表数据
打开表 → **Data** 标签页：
- **分页** —— 底栏在同一行显示 `总记录数 · < 上一页 1 2 3 … 下一页 > · 每页条数`。通过下拉框更改每页条数（10/20/50/100）。
- **排序** —— 点击列标题循环切换 `ASC → DESC → 无`。
- **过滤** —— 使用过滤控件添加 `WHERE` 条件。
- **编辑 / 删除** —— 使用行操作按钮（`✏️` / `🗑️`）；`✏️` 打开内联编辑器。
- **插入** —— **Insert Data** 工具栏按钮添加新行。
- **导出** —— **Export** 下拉菜单支持 CSV（及其他格式）。

在 VSCode 内会打开原生 **Save** 对话框（webview 自身不能写文件）；导出完成后通知栏提供 **Open File** / **Reveal in Explorer**。

列标题使用固定的浅色主题，无论 VSCode 配色主题如何都能清晰阅读。

### 8. 查看表结构
**Structure** 标签页列出列（名称、类型、可空、默认值、主键、注释）。其它标签页显示 **Indexes**、**Foreign Keys / Relationships** 和生成的 **SQL** DDL。

### 9. 执行 SQL
从连接的内联 `$(terminal)` 操作（或命令 **`Database Tool: New Query`**）打开 **SQL Query** 面板：
- 在编辑器中编写 SQL（语法高亮 + 代码片段）。
- 按 `Ctrl/Cmd+Enter` 执行。
- 结果以可排序、分页的表格呈现。

### 10. 右键快捷操作
右键树节点可使用以下操作：

| 节点 | 操作 |
| --- | --- |
| 连接 | Open Database Browser、New Query、Edit、Test Connection、Delete、**添加到 AI 对话** |
| 数据库 | Backup / Restore、**添加到 AI 对话** |
| 表 | Copy Table Name、Copy SELECT、View Data、View Structure、**添加到 AI 对话** |

> 💡 所有命令也可从命令面板调用；如果参数不是树节点，会弹出**快速选择**让你挑选连接。

### 11. ⭐ AI 联动：添加到 AI 对话（数据分析）

这是 fdb2 的重点能力：**把数据库引用直接带进 AI 对话，AI 按需调用工具读取表结构与数据并继续查询分析**，无需手工复制建表语句或贴查询结果。

**三步上手**

1. 在左侧数据库树中右键连接 / 库 / 表节点，选择 **添加到 AI 对话**（或点击行内 `$(comment-discussion)` 图标）；**支持多选多个表一次添加**。也可运行命令面板 `Database Tool: Add to AI Chat` 交互式选择整个连接、单个库或多个表。工作台的连接 / 库 / 表详情页同样提供入口。
2. 插件只注入轻量引用（连接 / 库 / 表标识）与按需分析提示词，**点击时不会预先查询表结构或样例数据**，按宿主能力注入 AI 输入框：
   - **原生 VSCode 1.105+**：写入按当前引用命名的 `.md` 引用文件（`fdb2-ref-<连接/库/表>-<hash>.md`），作为唯一的 `@文件名` chip 加入输入框；重复添加同一引用复用同一文件，不再附加通用的 `#dbtoolAttached` 工具 chip（1.99–1.104 用工具引用 chip）；
   - **CodeBuddy / Trae**：以 `@Database` 上下文项加入输入框；
   - **Cline / Continue / Roo Code / Cursor 等**：聚焦输入框后粘贴或预填文本，不自动发送。
3. 直接在 AI 对话框提问（若当前模式看不到 `dbtool_*` 工具，请切到 **Agent 模式**或用 `#dbtoolAttached` 显式引用），例如：
   - `分析已添加的 orders 表和 users 表，找出近 30 天复购率下降的原因`
   - `根据表结构写一条统计各状态订单数的 SQL，带上 LIMIT 并用 dbtool_query 执行看结果`
   - `对比这几张表的字段设计，给出索引优化建议`

**AI 可用工具（按需读取结构与查数）**

| 宿主 | 接入方式 | 说明 |
| --- | --- | --- |
| 官方 VSCode | `vscode.lm.registerTool` 原生 LM 工具 | 无需任何 MCP 配置 |
| CodeBuddy | 自动注册临时 stdio MCP server（`dist/mcp.js`） | 解绑后不留全局配置；也可运行 `Database Tool: Copy MCP Config` 手动配置 |
| 其它 AI 编辑器 | 复制 MCP 配置到剪贴板 | 粘贴到编辑器的 MCP 设置后即可使用 |

7 个只读工具：`dbtool_attached`（仅在标识不明确时调用，查看已添加引用）、`dbtool_list_databases`、`dbtool_list_tables`（含视图）、`dbtool_describe_table`（列 / 索引 / 外键）、`dbtool_sample_rows`（≤20 行 / 页，可翻页）、`dbtool_query`（单条有界只读 SQL）、`dbtool_aggregate`（MongoDB 只读聚合管道）。工具定义与作用域校验在原生 LM 工具和 MCP 之间共用。

**引用范围**：连接级引用可查整个连接；库级引用仅限该库，SQL 显式引用其它 schema 会被拒绝；表级引用可执行只读 SQL，但 `FROM` / `JOIN` 的表必须全部在已添加的表内。MongoDB 不能执行 SQL，改用 `dbtool_aggregate`。

**安全边界**：`dbtool_query` 仅允许单条只读 SQL（SELECT / WITH / EXPLAIN / SHOW / DESC / PRAGMA），必须写 `LIMIT` 或用 `GROUP BY` / `COUNT` 等聚合，无界全表扫描与写操作会被拒绝；`dbtool_aggregate` 必须包含 `$limit` / `$group` / `$count`，拒绝 `$out` / `$merge` 等写阶段并校验 `$lookup` 目标；上下文与工具均不接触密码 / 令牌。状态栏显示当前引用数，点击或运行 `Database Tool: Clear AI Chat Database References` 可清除。

**AI 受控写闭环（可选）**：设置 `dbtool.ai.enableWrite = true` 后，官方 VSCode 额外开放 `dbtool_preview_change` / `dbtool_apply_change` 两个宿主专属工具（MCP 子进程不暴露写工具）：先预览 SQL 与风险等级，再经原生弹窗逐条确认才执行；只读连接与标记 `production` 的连接默认拒绝写入（除非显式开启 `dbtool.ai.allowProductionWrite`）。

### 12. 原生 SQL 文件与开发工作流

- **`.sql` 文件直接执行**：CodeLens 提供「执行全部 / 执行此语句 / 绑定连接 / 解释上次错误」；文件头 `-- @connection: 名称`、`-- @database: 库名` 绑定目标，结果输出到 **fdb2 SQL Results** 面板，写语句同样走只读/生产/人工确认策略；报错时可一键回灌 AI 对话解释。
- **结果交付**：`Database Tool: Export Last Query Result` 导出 CSV / Markdown / JSON / SQL INSERT；`Insert Last Result into Editor` 把结果表格插入当前编辑器。
- **Schema Diff**：`Database Tool: Compare Schemas & Preview Migration` 对比两个连接/库的结构，生成迁移 DDL 预览，可保存为 `.sql`、逐条确认应用或交给 AI 解读。
- **全格式导出**：树右键 *Export Table / Schema…* 支持表数据 CSV / Excel / JSON / SQL，以及单表 / 整库结构 SQL。
- **SSH 隧道**：`Database Tool: Start SSH Tunnel` 复用系统 `ssh -L` 与 `~/.ssh/config` 主机别名/私钥建立本地端口转发，状态栏管理，并可一键创建指向隧道端口的连接（无需额外 npm 依赖）。
- **查询历史与慢查询**：`Database Tool: Query History` 重跑 / 复制 / 交给 AI 优化历史 SQL；`Slow Queries` 查看后端采集的慢查询。连接列表带 3 秒短缓存；`Open Workbench in Split View` 支持分栏并排对比。

---

## ⚙️ 设置

打开 **Settings → Extensions → Database Tool**（或写入 `settings.json`）：

| 设置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `dbtool.queryLimit` | number | `200` | 表数据默认每页条数（页面未指定时使用）。 |
| `dbtool.dataDir` | string | `""`（空） | 连接配置与缓存目录。空值 = 复用桌面端 `db_tool` 的 `~/.fdb2`（从而共享已有连接）。 |
| `dbtool.ai.enableWrite` | boolean | `false` | 向 AI 对话开放受控写工具；每次执行仍需人工弹窗确认。 |
| `dbtool.ai.allowProductionWrite` | boolean | `false` | 允许对标记为 `production` 的连接执行写操作。 |

示例：
```json
{
  "dbtool.queryLimit": 100,
  "dbtool.dataDir": "/custom/path/.fdb2"
}
```

---

## 🧩 原生驱动

宿主将 `oracledb`、`better-sqlite3`、`sqlite3` 和 `@sap/hana-client` 标记为 **external**，运行时从本扩展的 `node_modules` 加载。生产构建会把 `oracledb`（N-API，自带 macOS / Linux / Windows 预编译二进制）复制进 VSIX，因此 **Oracle 无需手动 `npm install`**。

**SQLite** 在 VS Code 宿主（Node >= 22.5）中使用内置的 `node:sqlite`，避免原生绑定的 `NODE_MODULE_VERSION` 不匹配问题。其它宿主优先使用原生 `better-sqlite3`，加载失败时回退到 `node:sqlite`。

**SAP HANA** 仍需针对编辑器宿主的 Node ABI 编译 `@sap/hana-client`。如需使用：

```bash
cd packages/vscode
npm rebuild
```

**MySQL / PostgreSQL / SQL Server / ClickHouse / MongoDB / CockroachDB** 使用纯 JS 驱动，开箱即用。

---

## ❓ 常见问题

**这是免费的 DBeaver / Navicat / DataGrip 替代品吗？** 是的。fdb2 采用 MIT 许可，把连接管理、SQL 编辑器和数据表格直接嵌入编辑器，无需切换到独立的数据库 GUI。

**如何在 VS Code 中查看 SQLite `.db` / `.sqlite` 文件？** 添加 `sqlite` 类型连接，指向文件的绝对路径，然后打开表的 *Data* 标签页。如果原生驱动的 ABI 与编辑器宿主不匹配，fdb2 会自动回退到 Node 内置的 `node:sqlite`（见上方 *原生驱动*）。

**一个扩展能同时处理 MySQL、PostgreSQL 和 MongoDB 吗？** 可以 —— 所有支持的引擎共用同一个活动栏浏览器、SQL 工作台和数据表格，每个连接保留自己的编辑器标签页。

**如何连接 VPN、私有子网或跳板机后的数据库？** 添加一个 `remote` 连接指向能访问该数据库的 `fdb2` 服务。结构浏览、SQL、DDL 和数据操作都通过 HTTP 代理，数据库密码只保留在远程服务。

**免费、开源、需要账号吗？** 免费，MIT 许可，无需账号。连接配置保存在本地 `~/.fdb2/connections.json`，默认与桌面端共享。

---

## 🛠️ 贡献指南

扩展把 `fdb2` web UI 嵌入 VSCode Webview。原生 **活动栏树**驱动导航，宿主（`TypeScript`）通过 `postMessage` 与 webview 交互（`src/protocol.ts`），并复用 `db_tool/server` 后端（TypeORM + 各数据库方言）。源码、构建脚本和 CI workflow 见 [GitHub 仓库](https://github.com/fefeding/fdb2/tree/main/packages/vscode)。

```bash
cd packages/vscode && npm install
npm run build          # esbuild 宿主 + Vite webview
npm run watch          # 宿主 watch 模式
# 在 VS Code 中按 F5 -> 扩展开发宿主
```

仓库根目录的等价脚本：`npm run build:vscode`（仅 webview）、`npm run build:vscode:extension`（仅宿主）、`npm run vscode:dev`（宿主 watch 模式）、`npm run vscode:package`（打包 `.vsix`）。

发布自动化：推送 `dbtool-v<version>` 标签会构建 `.vsix` 并发布到 VS Code Marketplace 和 Open VSX（`.github/workflows/build-vsix.yml`）。标签必须与 `package.json` 的 `version` 一致。

---

## 🙏 支持与反馈

如果 fdb2 对你有帮助，在 **Marketplace 上评分**是帮助其他开发者发现它的最有效方式 —— 你也可以运行 **`Database Tool: Rate fdb2`** 命令打开评分页。Bug 和功能需求欢迎提交到 [GitHub Issues](https://github.com/fefeding/fdb2/issues)。

---

## 📄 许可

MIT —— 完全开源，免费使用。
