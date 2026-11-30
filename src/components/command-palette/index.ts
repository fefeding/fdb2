/**
 * 全局命令面板状态与命令注册（Web / Electron / VSCode webview 共用）。
 * 组件只负责渲染，命令执行前统一关闭面板；页面跳转从 app 上取当前 router。
 */
import { reactive } from 'vue';
import type { App } from 'vue';
import { ConnectionService, DatabaseService } from '@/service/database';
import { getT } from '@/i18n';

export interface PaletteCommand {
  id: string;
  title: string;
  subtitle?: string;
  category?: string;
  icon?: string;
  run: () => void | Promise<void>;
}

export type PaletteMode = 'root' | 'connections' | 'tables';

export const paletteState = reactive({
  visible: false,
  query: '',
  selected: 0,
  commands: [] as PaletteCommand[],
  loading: false,
  mode: 'root' as PaletteMode
});

const connectionService = new ConnectionService();
const databaseService = new DatabaseService();
let appRef: App | null = null;
let keydownInstalled = false;

function unwrap(value: any): any {
  return value?.data ?? value;
}

function currentRouter(): any {
  return appRef?.config.globalProperties.$router;
}

function navigate(path: string, query?: Record<string, any>) {
  const router = currentRouter();
  if (router) void router.push({ path, query });
}

function rootCommands(): PaletteCommand[] {
  const t = getT();
  const nav = t('commandPalette.categoryNavigate');
  return [
    {
      id: 'goto-explorer',
      title: t('commandPalette.gotoExplorer'),
      category: nav,
      icon: 'bi bi-diagram-3',
      run: () => navigate('/database/explorer')
    },
    {
      id: 'goto-sql',
      title: t('commandPalette.gotoSql'),
      category: nav,
      icon: 'bi bi-terminal',
      run: () => navigate('/database/sql-query')
    },
    {
      id: 'goto-history',
      title: t('commandPalette.gotoHistory'),
      category: nav,
      icon: 'bi bi-clock-history',
      run: () => navigate('/database/query-history')
    },
    {
      id: 'goto-monitor',
      title: t('commandPalette.gotoMonitor'),
      category: nav,
      icon: 'bi bi-activity',
      run: () => navigate('/database/monitor')
    },
    {
      id: 'goto-schema-diff',
      title: t('commandPalette.gotoSchemaDiff'),
      category: nav,
      icon: 'bi bi-git',
      run: () => navigate('/database/schema-diff')
    },
    {
      id: 'switch-connection',
      title: t('commandPalette.switchConnection'),
      category: nav,
      icon: 'bi bi-hdd-rack',
      run: () => { void openPalette('connections'); }
    },
    {
      id: 'goto-table',
      title: t('commandPalette.gotoTable'),
      category: nav,
      icon: 'bi bi-table',
      run: () => { void openPalette('tables'); }
    },
    {
      id: 'refresh',
      title: t('commandPalette.refresh'),
      category: nav,
      icon: 'bi bi-arrow-clockwise',
      run: () => window.dispatchEvent(new CustomEvent('dbtool:refresh'))
    }
  ];
}

async function connectionCommands(): Promise<PaletteCommand[]> {
  const t = getT();
  const list = unwrap(await connectionService.getAllConnections()) || [];
  return (Array.isArray(list) ? list : []).map((connection: any) => ({
    id: `connection:${connection.id}`,
    title: String(connection.name || connection.id),
    subtitle: String(connection.type || ''),
    category: t('commandPalette.categoryConnection'),
    icon: 'bi bi-hdd-rack',
    run: () => navigate('/database/explorer', { connectionId: connection.id })
  }));
}

async function tableCommands(): Promise<PaletteCommand[]> {
  const t = getT();
  const list = unwrap(await connectionService.getAllConnections()) || [];
  const commands: PaletteCommand[] = [];
  for (const connection of (Array.isArray(list) ? list : []).slice(0, 20)) {
    let databases: any[] = [];
    try {
      databases = unwrap(await databaseService.getDatabases(connection.id)) || [];
    } catch {
      continue;
    }
    for (const database of (Array.isArray(databases) ? databases : []).slice(0, 10)) {
      const dbName = typeof database === 'string' ? database : database?.name;
      if (!dbName) continue;
      let tables: any[] = [];
      try {
        tables = unwrap(await databaseService.getTables(connection.id, dbName)) || [];
      } catch {
        continue;
      }
      for (const table of (Array.isArray(tables) ? tables : []).slice(0, 50)) {
        const tableName = typeof table === 'string' ? table : table?.name;
        if (!tableName) continue;
        commands.push({
          id: `table:${connection.id}:${dbName}:${tableName}`,
          title: String(tableName),
          subtitle: `${connection.name || connection.id} / ${dbName}`,
          category: t('commandPalette.categoryTable'),
          icon: 'bi bi-table',
          run: () => navigate('/database/explorer', {
            connectionId: connection.id, database: dbName, table: tableName
          })
        });
      }
    }
  }
  return commands;
}

export async function refreshPaletteCommands(): Promise<void> {
  paletteState.loading = true;
  try {
    if (paletteState.mode === 'connections') paletteState.commands = await connectionCommands();
    else if (paletteState.mode === 'tables') paletteState.commands = await tableCommands();
    else paletteState.commands = rootCommands();
    paletteState.selected = 0;
  } catch {
    paletteState.commands = [];
  } finally {
    paletteState.loading = false;
  }
}

export function openPalette(mode: PaletteMode = 'root'): void {
  paletteState.visible = true;
  paletteState.mode = mode;
  paletteState.query = '';
  paletteState.selected = 0;
  void refreshPaletteCommands();
}

export function closePalette(): void {
  paletteState.visible = false;
  paletteState.loading = false;
}

export async function runPaletteCommand(command: PaletteCommand): Promise<void> {
  closePalette();
  await command.run();
}

export function movePaletteSelection(delta: number, total = paletteState.commands.length): void {
  if (total === 0) return;
  paletteState.selected = (paletteState.selected + delta + total) % total;
}

function onGlobalKeydown(event: KeyboardEvent): void {
  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (modifier && !event.altKey && (key === 'k' || (event.shiftKey && key === 'p'))) {
    event.preventDefault();
    openPalette();
  } else if (event.key === 'Escape' && paletteState.visible) {
    closePalette();
  }
}

export const commandPalette = {
  install(app: App) {
    appRef = app;
    app.config.globalProperties.$commandPalette = { open: openPalette };
    // HMR 或重复 install 时不重复挂全局监听，避免一次按键打开多次面板
    if (!keydownInstalled) {
      keydownInstalled = true;
      window.addEventListener('keydown', onGlobalKeydown);
    }
  }
};
