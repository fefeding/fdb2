
const routes = [
  {
    path: '/database',
    component: () => import('./layout.vue'),
    redirect: '/database/index',
    meta: {
      titleKey: 'nav.databaseManagement',
      icon: 'bi-database',
      needAuth: false
    },
    children: [
      {
        path: 'index',
        name: 'database-index',
        component: () => import('./explorer.vue'),
        meta: {
          titleKey: 'nav.databaseHome',
          icon: 'bi-house',
          needAuth: false
        }
      },
      {
        path: 'explorer',
        name: 'database-explorer',
        component: () => import('./explorer.vue'),
        meta: {
          titleKey: 'nav.databaseExplorer',
          icon: 'bi-diagram-3',
          needAuth: false
        }
      },
      {
        path: 'dashboard',
        name: 'database-dashboard',
        component: () => import('./index.vue'),
        meta: {
          titleKey: 'nav.databaseHome',
          icon: 'bi-house',
          needAuth: false
        }
      },
      {
        path: 'sql-query',
        name: 'database-sql-query',
        component: () => import('./components/sql-query-editor.vue'),
        meta: {
          titleKey: 'nav.sqlQuery',
          icon: 'bi-terminal',
          needAuth: false
        }
      },
      {
        path: 'query-history',
        name: 'database-query-history',
        component: () => import('./components/query-history.vue'),
        meta: {
          titleKey: 'queryHistory.title',
          icon: 'bi-clock-history',
          needAuth: false
        }
      },
      {
        path: 'monitor',
        name: 'database-monitor',
        component: () => import('./components/database-monitor.vue'),
        meta: {
          titleKey: 'monitor.title',
          icon: 'bi-activity',
          needAuth: false
        }
      },
      {
        path: 'schema-diff',
        name: 'database-schema-diff',
        component: () => import('./components/schema-diff-wizard.vue'),
        meta: {
          titleKey: 'schemaDiff.title',
          icon: 'bi-git',
          needAuth: false
        }
      },
    ]
  }
];

export default routes;