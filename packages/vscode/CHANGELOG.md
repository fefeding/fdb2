# Changelog

## 1.3.10

- **备份命令乱码修复**：修正 1.3.8 中外部命令报错仅在 Windows 上可读的问题——非 Windows 运行环境收到 `cmd.exe` 的 GBK 报错时，现在也能正确解码并识别「命令不存在」，从而给出安装 `mysqldump` / `mysql` / `pg_dump` 等客户端的提示，并按预期自动降级为纯 Node 逻辑备份与恢复
- **CI 稳定性**：修复备份命令单测受随机临时目录名影响而偶发失败的问题

## 1.3.8

- **备份可靠性**：修复 Windows 下备份命令输出乱码（按系统代码页解码 stderr，并掩码命令行中的密码）；`mysqldump` / `mysql` 客户端缺失时自动降级为纯 Node 逻辑备份与恢复，不再直接报错
- **执行状态与结果文件**：备份、恢复、优化、维护等耗时操作实时回传进度与已用时，超时放宽至 30 分钟；备份结果文件支持一键打开与在资源管理器/文件系统中显示
- **数据库工具界面**：每个小工具拥有独立弹窗工作区，打开仅准备参数、不再点击即执行；导出结构可选整库或指定表并自定义文件名；只读查询先展示将要执行的 SQL
- **进程管理**：进程列表结果支持按 ID 终止指定 MySQL 进程（`KILL`），终止前二次确认并保护当前工具连接
- **多语言**：备份/恢复提示、结果信息与错误文案适配当前语言环境（中/英）
- **SQL 编辑器**：写语句执行回执展示匹配/变更行数与原始响应，便于确认写入结果

## 1.2.30

- **安全与执行计划**：EXPLAIN 仅接受单条只读 SQL；慢查询采样补齐 CRUD/DDL，并对 SQL 字面量与错误文本脱敏；监控接口限制为本地/扩展宿主调用
- **健康检查与监控**：MySQL `CHECK TABLE` 错误行不再误报健康；表清单失败时跳过依赖检查；补齐索引有效性降级、原因码与中英文展示
- **导出与进度**：ClickHouse / CockroachDB / SAP HANA 改用流式 XLSX 写出；MongoDB 导出游标确保关闭；Oracle 不再导出分页辅助列 `RNUM`；导出进度增加写盘心跳与运行中任务保护
- **服务端与 CI**：统一健康检查路由、实验性标记与字符串参数校验；代理环路按归一化 URL 检测；CI 测试任务收窄权限并修正 pnpm 缓存路径

## 1.2.29

- **建表字段类型完善**：新增 ClickHouse / CockroachDB / SAP HANA 类型选项；修复 ClickHouse 类型大小写与复合类型 DDL；不支持自增的数据库不再显示可勾选的自增框
- **自增能力对齐各数据库**：补齐 PostgreSQL / Oracle / SQL Server 可自增类型，SQLite 仅允许 `INTEGER` 自增，Oracle `NUMBER` 等数值列可正确生成 `IDENTITY`
- **数据库功能修复**：修复 CockroachDB 过程列表、MSSQL 导出表限定、SQLite 视图查询与备份路径、定时备份计划、跨库表同步及 MongoDB 文档值同步

## 1.2.28

- **移除激活后自动评分弹窗**：为避免打扰用户，去掉第 3 次激活后的自动询问；保留手动命令 `Database Tool: Rate fdb2`（用户主动调用时才打开 Marketplace 评分页），README 的评分引导保持不变

## 1.2.27

- **扩展内引导评分（冲量）**：
  - 新增命令 `Database Tool: Rate fdb2`，一键打开 Marketplace 评分页
  - 第 3 次激活后温和弹窗询问评分（`globalState` 记录状态，仅问一次，可「不再询问」），不收集任何数据
- **市场页截图增强**：README 新增 Screenshots 区块，复用桌面端同款 web UI 截图（连接浏览器、SQL 编辑器、可排序数据网格），并加入「评分/反馈」引导区块
- 注：本次为纯元数据 + 宿主命令改动，不涉及 webview 资源加载方式

## 1.2.26

- **市场 SEO / 可发现性优化**（纯元数据，无功能改动）：
  - `displayName` 改为 `Database Client (fdb2) - SQL Editor for MySQL, PostgreSQL, SQLite, MongoDB`，描述前置高意图关键词
  - `keywords` 由 11 个扩充至 28 个（含 `sql client`/`database explorer`/`db client`/`table editor`、各数据库名、`dbeaver alternative`/`navicat alternative` 及中文 `数据库`/`数据库客户端`）
  - `package.json` 新增 `galleryBanner`、`homepage`、`bugs` 展示字段
  - `README.md` 重写开篇为关键词密集的导引，新增「9+ 数据库支持表」、长尾 FAQ 与中文说明，并把开发/构建/发布说明收拢至末尾 *For contributors*
  - 根 `README.md` 同步插件名并加入 Marketplace 直达链接

## 1.2.25

- **数据库树按类型着色徽章**：连接节点不再统一使用 `database` 主题图标，改为内联 SVG 徽章（M/P/CR/O/MS/MG/CH/S/H），配色与各数据库品牌一致；数据库节点图标改为圆柱体
- **多数据库方言支持与端到端修复**：
  - Oracle：修复 `getDatabases` 返回 null、占位符、分页、保留字别名、自增列、列名大小写等问题
  - CockroachDB：修正 schema 过滤、`getIndexes` 语法、pg 数组解析
  - ClickHouse：补齐无事务连接降级，端到端验证通过
  - MSSQL/SQLite：导出 Schema 容错，MSSQL 注释幂等
  - SAP HANA：缺驱动时给出明确安装提示，标记为实验性
- **MongoDB**：首次插入后刷新结构，避免空集合看不到列头
- 新增端到端验证脚本 `scripts/verify-db-support.cjs` 及对应单测
