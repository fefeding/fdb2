# Database Tool (fdb2) — Database Client & SQL Editor for VS Code

[中文](README_zh.md) | English

**A free, open-source database client for VS Code with AI chat integration.** Connect to MySQL, PostgreSQL, SQLite, SQL Server, MongoDB, Oracle, ClickHouse, CockroachDB and SAP HANA; browse schemas, run SQL queries, edit table data and export CSV **without ever leaving VSCode** — **and attach connections, databases or tables to your AI chat with one click so the AI can fetch real schemas and data on demand through tools**. One extension instead of a separate client for every database — a lightweight alternative to standalone tools such as DBeaver or Navicat.

![Database Tool (fdb2) database explorer and SQL editor running in VS Code](https://raw.githubusercontent.com/fefeding/fdb2/main/public/fdb2.png)

- **SQL editor + database explorer in one place** — a native Activity Bar tree (Connection → Database → Table → Column) plus a full workbench webview.
- **One client for 9+ databases** — SQL and NoSQL, see the supported databases table below.
- **Data grid, not just a query console** — pagination, sorting, WHERE filters, insert/edit/delete rows and CSV export.
- **AI-linked data analysis** — attach a connection, a database, or one/multiple tables to your AI chat with one click. The AI fetches real schemas and sample rows on demand through read-only tools and can dig deeper (native LM tools in official VSCode, MCP in CodeBuddy), strictly scoped to the references you attached.
- **Free & open source** — MIT licensed; connection settings stay on your machine in `~/.fdb2/connections.json`.
- **Works with the desktop app** — the same `fdb2` UI and connection config are available as a [desktop app / CLI](https://github.com/fefeding/fdb2#readme) for Windows, macOS and Linux.

---

## ✨ Features

- **Connection management** — Add / edit / delete / test connections from the Activity Bar's **Database Tool** view. Connection config is shared with the desktop `fdb2` app under `~/.fdb2/connections.json` (overridable via the `dbtool.dataDir` setting).
- **Remote proxy connections** — Point a connection at a remote `fdb2` server over HTTP and work with the databases that server exposes, even when they are unreachable from this machine (see *Connect through a remote service* below).
- **Object explorer tree** — A native VSCode tree: **Connection → Database → Table → Column**. Click any node to open the related panel.
- **Per-connection tabs** — Clicking the *same* connection (or its databases/tables) reuses the same editor tab; clicking a *different* connection opens a brand-new tab, so you can compare multiple databases side by side.
- **SQL query** — A dedicated query panel that executes arbitrary SQL and renders results as a sortable, paginated table (`Ctrl/Cmd+Enter` to run).
- **Data browsing & editing** — Paginated table data with WHERE filtering, row insert/edit/delete, and CSV export.
- **Table structure** — Inspect columns, types, primary keys, indexes, foreign keys and relationships.
- **⭐ AI linkage (Add to AI Chat)** — One-click attach a connection, a database, or one/multiple tables to your AI chat as a reference chip / `@Database` context, plus 7 read-only `dbtool_*` tools so the AI can fetch real schemas, sample rows, SQL results and MongoDB aggregations on demand. Only attached references are reachable; no credentials ever leave the backend.
- **Supported databases** — 9+ engines in one client, see the table below.

---

## 🗄️ One client for 9+ databases

| Database | Driver | Notes |
| --- | --- | --- |
| MySQL (MariaDB / TiDB via the MySQL protocol) | pure JS | works out of the box |
| PostgreSQL, CockroachDB | pure JS | works out of the box |
| SQL Server (MSSQL) | pure JS | works out of the box |
| MongoDB (NoSQL / document store) | pure JS | works out of the box |
| ClickHouse | HTTP, pure JS | default port `8123`, Basic auth |
| SQLite (`.db` / `.sqlite`) | built-in / native | Node's `node:sqlite` (fallback), `better-sqlite3` |
| Oracle | N-API native | `oracledb` (bundled in the VSIX) |
| SAP HANA | native | `@sap/hana-client` (experimental) |

Oracle and SQLite work out of the box in the published extension; SAP HANA still needs its native driver — see *Native drivers* below.

---

## 📥 Installation

### From the Marketplace (recommended)
[Install from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=fefeding.vscode-fdb2), or search for **"Database Client (fdb2)"** in the VSCode Extensions view (`Ctrl/Cmd+Shift+X`) and click **Install**. The extension is also published on Open VSX for VS Code forks.

Building from source? See the *For contributors* section at the end of this page.

---

## 🚀 Getting Started

### 1. Open the Database Tool view
Click the **Database Tool** icon in the Activity Bar (left side). If you don't see it, open the Command Palette (`Ctrl/Cmd+Shift+P`) and run **`Database Tool: Add Connection`** — that will reveal the view automatically.

The tree starts empty with a welcome view: *"No database connections yet."* plus an **Add Connection** button.
You can also collapse/expand everything with the tree's **Collapse All** action.

### 2. Add a connection
There are three ways to open the **Add Connection** form:
- Click the **`+`** button at the top of the Database Tool view.
- Right-click empty space in the tree and choose **Add Connection**.
- Run the command **`Database Tool: Add Connection`** from the Command Palette.

Fill in:
| Field | Description |
| --- | --- |
| Name | A friendly label (shown in the tree and tab title). |
| Type | `mysql`, `postgres`, `sqlserver`, `sqlite`, `oracle`, `mongodb`, `clickhouse`, `cockroachdb`, `sap`, `remote` … |
| Host / Port | Server address (ignored for SQLite file-based databases). |
| User / Password | Credentials. |
| Database | Optional default database. |
| (SQLite) File | Absolute path to the `.db` / `.sqlite` file. |
| (ClickHouse) Auth | Uses the HTTP interface (default port `8123`) with Basic auth and the default user `default`. |
| (remote) Service URL | Base URL of a remote `fdb2` server, e.g. `http://10.0.0.5:9800` — the service **root**, no trailing `/api`. |
| (remote) Access Token | Optional. Only needed when the remote server runs with `DB_TOOL_REMOTE_TOKEN`. |

Then click **Save**. The connection appears in the tree and the form panel closes.

> 💡 Connections are stored at `~/.fdb2/connections.json` and are **shared** with the desktop `fdb2` app by default.

### 2b. Connect through a remote service (HTTP proxy)

If the database is **not reachable from this machine** (corporate VPN, private subnet, bastion host…), run `fdb2` on a machine that *can* reach it and let the extension talk to that service over HTTP:

1. **On the machine that can reach the database** — start the service and make sure it is reachable from here:
   ```bash
   fdb2 start -p 9800
   # then open http://<remote-ip>:9800 in a browser to confirm
   ```
2. **On that remote service** — add the real database connections as usual.
3. **Here in the extension** — *Add Connection* → **Type: `remote`** → fill **Service URL** (and **Access Token** if the remote server requires one) → **Save**.

The remote server's connections are then merged into your local connection list, and everything (schema browsing, SQL, DDL, data CRUD, export, plus editing/deleting the connection config) is forwarded to the remote server and executed there. The remote database password stays on the remote server and is never sent to this client.

> 🔒 To protect a remote server, start it with `DB_TOOL_REMOTE_TOKEN=<secret>`; it then rejects HTTP requests without a matching `x-db-tool-token` header. Put the same value in the proxy connection's **Access Token** field. Set the token **only on the remote server** — setting it locally would lock out your own client. The check guards the HTTP entry point only; in-process calls from the extension host are unaffected. You can persist the token with `fdb2 token set <secret>` so that `fdb2 start` applies it automatically (run `fdb2 token get` to view it).

> ℹ️ Proxying is one level deep (`A → B → C` is not supported), and the remote service must be reachable from this machine.

### 3. Test a connection
Right-click a connection → **Test Connection** (or use the inline `✓` action). A success/error toast appears.

### 4. Browse the schema
Expand a connection to see its **databases**, expand a database to see its **tables**, expand a table to see its **columns**. Each level is loaded lazily from the live database.

### 5. Open the workbench (content area)
Click a **connection / database / table** node (or use the inline `$(database)` / `$(table)` actions) to open the **workbench** webview on the right:
- **Connection node** → connection overview: quick actions, database list, and tabs for *Databases / SQL Query*.
- **Database node** → database detail: tables, views, stored procedures, and structure tabs.
- **Table node** → table detail with *Data / Structure / Indexes / Relationships / SQL* tabs.

The webview's left sidebar tree is hidden inside the editor — all navigation is driven by the **native Activity Bar tree**, which is the single source of truth.

### 6. Tab behavior (important)
- Clicking the **same connection** (or any of its databases/tables) keeps you in the **same editor tab**; the tab title updates to reflect the current object, e.g. `server.jm47.com · db_account · users`.
- Clicking a **different connection** opens a **new editor tab**. Close a tab anytime; reopening that connection creates a fresh tab (no conflict).

### 7. Work with table data
Open a table → **Data** tab:
- **Pagination** — the bottom bar shows `total records · < prev 1 2 3 … next > · page size` all on **one line**. Change page size via the dropdown (10/20/50/100).
- **Sorting** — click a column header to cycle `ASC → DESC → none`.
- **Filtering** — use the filter controls to add `WHERE` conditions.
- **Edit / Delete** — use the row action buttons (`✏️` / `🗑️`); `✏️` opens an inline editor.
- **Insert** — the **Insert Data** toolbar button adds a new row.
- **Export** — the **Export** dropdown supports CSV (and other formats).
Inside VSCode a native **Save** dialog opens (the webview itself cannot write files); once the export finishes, a notification offers **Open File** / **Reveal in Explorer**.

Column headers use a fixed light theme so names are always readable regardless of your VSCode color theme.

### 8. Inspect table structure
The **Structure** tab lists columns (name, type, nullable, default, primary key, comment). Additional tabs show **Indexes**, **Foreign Keys / Relationships**, and the generated **SQL** DDL.

### 9. Run SQL
From a connection's inline `$(terminal)` action (or the command **`Database Tool: New Query`**), open the **SQL Query** panel:
- Write SQL in the editor (syntax highlighting + snippets).
- Press `Ctrl/Cmd+Enter` to execute.
- Results render in a sortable, paginated grid.

### 10. Context menu quick actions
Right-click tree items for context actions:

| Node | Actions |
| --- | --- |
| Connection | Open Database Browser, New Query, Edit, Test Connection, Delete, **Add to AI Chat** |
| Database | Backup / Restore, **Add to AI Chat** |
| Table | Copy Table Name, Copy SELECT, View Data, View Structure, **Add to AI Chat** |

> 💡 All commands are also available from the Command Palette; if the argument is not a tree node, a **quick pick** lets you choose the connection.

### 11. ⭐ AI linkage: Add to AI Chat (data analysis)

The headline capability: **bring database references straight into your AI chat so the AI fetches real schemas and sample rows only when needed, then keeps digging with read-only queries** — no manual copying of `CREATE TABLE` statements or query dumps, and no slow pre-fetching when you click attach.

**Three steps**

1. Right-click a connection / database / table in the Database Explorer and choose **Add to AI Chat** (or click the inline `$(comment-discussion)` icon); **multiple tables can be selected at once**. You can also run `Database Tool: Add to AI Chat` from the Command Palette to pick a whole connection, a database, or multiple tables interactively. The workbench connection / database / table detail pages provide the same entry points.
2. The extension injects only lightweight references (connection / database / table identifiers) plus an on-demand prompt — **no schema or sample-row queries are run when you click** — according to host capabilities:
   - **Native VSCode 1.105+**: written to a contextually named `.md` reference file (`fdb2-ref-<连接/库/表>-<hash>.md`) and attached as the single `@filename` chip — repeated adds of the same reference reuse the same file, and no generic `#dbtoolAttached` chip is added (1.99–1.104 uses a tool reference chip);
   - **CodeBuddy / Trae**: added as an `@Database` context item;
   - **Cline / Continue / Roo Code / Cursor etc.**: focused input + paste or text prefill, never auto-sent.
3. Ask questions directly in the AI chat (if the `dbtool_*` tools are not visible, switch to **Agent mode** or reference `#dbtoolAttached` explicitly), for example:
   - `Analyze the attached orders and users tables and explain why repeat purchase rate dropped in the last 30 days`
   - `Write a SQL query counting orders by status based on the schema, add a LIMIT, then run it with dbtool_query`
   - `Compare these tables' column designs and suggest index improvements`

**How the AI gets tools**

| Host | Bridge | Notes |
| --- | --- | --- |
| Official VSCode | `vscode.lm.registerTool` native LM tools | No MCP configuration needed |
| CodeBuddy | Auto-registers a temporary stdio MCP server (`dist/mcp.js`) | No persistent global config; `Database Tool: Copy MCP Config` also available |
| Other AI editors | MCP config copied to clipboard | Paste into the editor's MCP settings once |

Seven read-only tools: `dbtool_attached` (optional: only when attached identifiers are unknown), `dbtool_list_databases`, `dbtool_list_tables` (including views), `dbtool_describe_table` (columns / indexes / foreign keys), `dbtool_sample_rows` (≤20 rows per page, paginated), `dbtool_query` (single bounded read-only SQL), `dbtool_aggregate` (read-only MongoDB pipelines). Definitions and scope checks are shared between native LM tools and MCP.

**Scope**: a connection attachment allows the whole connection; a database attachment is limited to that database (explicit references to other schemas are rejected); a table attachment can run read-only SQL as long as every `FROM` / `JOIN` table is attached. MongoDB does not support SQL — use `dbtool_aggregate` instead.

**Safety**: `dbtool_query` accepts a single read-only SQL statement (SELECT/WITH/EXPLAIN/SHOW/DESC/PRAGMA) and requires `LIMIT` or aggregation (`GROUP BY` / `COUNT` / ...); unbounded full scans and writes are rejected. `dbtool_aggregate` requires `$limit` / `$group` / `$count`, rejects `$out` / `$merge` and other system-state stages, and validates `$lookup` targets. Neither context nor tools ever expose passwords or tokens. The status bar shows the reference count; click it or run `Database Tool: Clear AI Chat Database References` to clear.

**Controlled AI writes (optional)**: with `dbtool.ai.enableWrite = true`, official VSCode additionally exposes `dbtool_preview_change` / `dbtool_apply_change` as host-only tools (never registered in the MCP child process). Preview returns the SQL and risk level; execution requires an explicit modal confirmation. Read-only connections and connections marked `production` are blocked by default (opt in via `dbtool.ai.allowProductionWrite`).

### 12. Native SQL files & developer workflow

- **Run `.sql` files directly**: CodeLens offers *Run All / Run Statement / Bind Connection / Explain Last Error*. Bind with `-- @connection: <name>` and `-- @database: <db>` headers; results go to the **fdb2 SQL Results** output channel, and writes follow the same read-only / production / confirmation policy. Errors can be handed to AI chat with one click.
- **Result delivery**: `Database Tool: Export Last Query Result` (CSV / Markdown / JSON / SQL INSERT) and `Insert Last Result into Editor`.
- **Schema Diff**: `Database Tool: Compare Schemas & Preview Migration` compares two connections/databases and generates migration DDL you can save, apply statement-by-statement with confirmation, or ask AI to explain.
- **Full export formats**: tree context menu *Export Table / Schema…* supports CSV / Excel / JSON / SQL data plus single-table and whole-database DDL.
- **SSH tunnels**: `Database Tool: Start SSH Tunnel` uses the system `ssh -L` with `~/.ssh/config` aliases and key auth (no extra npm dependency); status bar lets you manage tunnels and create a connection pointing at the tunnel port.
- **Query history & slow queries**: `Query History` replays / copies / sends SQL to AI; `Slow Queries` reads backend-captured slow queries. Connections are briefly cached (3s) and `Open Workbench in Split View` enables side-by-side comparison.

---

## ⚙️ Settings

Open **Settings → Extensions → Database Tool** (or add to `settings.json`):

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `dbtool.queryLimit` | number | `200` | Default page size for table data (used when the page does not specify one). |
| `dbtool.dataDir` | string | `""` (empty) | Directory for connection config & cache. Empty = reuse the desktop `db_tool` `~/.fdb2` (so existing connections are shared). |
| `dbtool.ai.enableWrite` | boolean | `false` | Expose controlled AI write tools; every execution still requires modal confirmation. |
| `dbtool.ai.allowProductionWrite` | boolean | `false` | Allow writes on connections marked `production`. |

Example:
```json
{
  "dbtool.queryLimit": 100,
  "dbtool.dataDir": "/custom/path/.fdb2"
}
```

---

## 🧩 Native drivers

The host marks `oracledb`, `better-sqlite3`, `sqlite3`, and `@sap/hana-client` as **external** and loads them from this extension's `node_modules` at runtime. The production build copies `oracledb` (N-API, with prebuilt binaries for macOS / Linux / Windows) into the VSIX, so **Oracle needs no manual `npm install`**.

**SQLite** uses Node's built-in `node:sqlite` in the VS Code host (Node >= 22.5), avoiding the `NODE_MODULE_VERSION` mismatch of native bindings. Other hosts prefer native `better-sqlite3` and fall back to `node:sqlite` when it cannot be loaded.

**SAP HANA** still needs `@sap/hana-client` compiled for the editor host's Node ABI. If you use it:

```bash
cd packages/vscode
npm rebuild
```

**MySQL / PostgreSQL / SQL Server / ClickHouse / MongoDB / CockroachDB** use pure-JS drivers and work out of the box.

---

## ❓ FAQ

**Is this a free DBeaver / Navicat / DataGrip alternative for VS Code?** Yes. fdb2 is MIT-licensed and embeds the connection manager, SQL editor and data grid directly in the editor, so you don't have to switch to a standalone database GUI.

**How do I view a SQLite `.db` / `.sqlite` file in VS Code?** Add a connection of type `sqlite`, point it at the absolute file path, then open the table's *Data* tab. If the native driver's ABI does not match the editor host, fdb2 falls back to Node's built-in `node:sqlite` automatically (see *Native drivers* above).

**Can one extension handle MySQL, PostgreSQL and MongoDB?** Yes — all supported engines share the same Activity Bar explorer, SQL workbench and data grid, and each connection keeps its own editor tab.

**How do I connect to a database behind a VPN, private subnet or bastion host?** Add a `remote` connection pointing at an `fdb2` service that can reach the database. Schema browsing, SQL, DDL and data operations are then proxied over HTTP, and the database password stays on the remote service.

**Is it free, open source, and does it need an account?** Free and MIT-licensed, no account required. Connection settings are stored locally in `~/.fdb2/connections.json` and shared with the desktop app by default.

---

## 🛠️ For contributors

The extension embeds the `fdb2` web UI inside a VSCode Webview. The native **Activity Bar tree** drives navigation, the host (`TypeScript`) exchanges `postMessage`s with the webview (`src/protocol.ts`) and reuses the `db_tool/server` backend (`TypeORM` + per-database dialects). Source, build scripts and the CI workflow live in the [GitHub repository](https://github.com/fefeding/fdb2/tree/main/packages/vscode).

```bash
cd packages/vscode && npm install
npm run build          # esbuild host + Vite webview
npm run watch          # host in watch mode
# Press F5 in VS Code -> Extension Development Host
```

Equivalent scripts from the repo root: `npm run build:vscode` (webview only), `npm run build:vscode:extension` (host only), `npm run vscode:dev` (host in watch mode), `npm run vscode:package` (package a `.vsix`).

Releases are automated: tagging `dbtool-v<version>` builds the `.vsix` and publishes it to the VS Code Marketplace and Open VSX (`.github/workflows/build-vsix.yml`). The tag must match the `version` in `package.json`.

---

## 🙏 Support & feedback

If fdb2 helps you manage databases inside VS Code, a **rating on the Marketplace** goes a long way — it's the single biggest factor in how other developers discover the extension. You can also run the **`Database Tool: Rate fdb2`** command from the Command Palette to open the review page. Bugs and feature requests are welcome in [GitHub Issues](https://github.com/fefeding/fdb2/issues).

---

## 📄 License

MIT — fully open source and free to use.
