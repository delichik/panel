import type { ExtraMessageModule } from '../extra';

/**
 * Overview page additions. Base `overviewPage.*` / `autoRefresh.*` keys live in
 * `src/i18n/index.ts`; only genuinely new copy belongs here.
 */
const messages: ExtraMessageModule = {
  en: {
    'overviewPage.heroLabel': 'Cluster overview',
    'overviewPage.cardsLabel': 'Node cards',
    'overviewPage.autoRefreshMenuLabel': 'Auto refresh interval',
    'overviewPage.autoRefreshTrigger': 'Auto refresh: {mode}',
    'overviewPage.staleTitle': 'Showing previously loaded data',
    'overviewPage.rebootRequiredShort': 'Reboot',
    'overviewPage.rebootRequiredHint': 'System reboot required after package updates',
    'overviewPage.panelHostShort': 'Seamark host',
    'overviewPage.panelHostHint': 'This server is running Seamark',
  },
  'zh-CN': {
    'overviewPage.heroLabel': '集群概览',
    'overviewPage.cardsLabel': '节点卡片',
    'overviewPage.autoRefreshMenuLabel': '自动刷新周期',
    'overviewPage.autoRefreshTrigger': '自动刷新：{mode}',
    'overviewPage.staleTitle': '当前显示上次加载的数据',
    'overviewPage.rebootRequiredShort': '需重启',
    'overviewPage.rebootRequiredHint': '系统软件包更新后需要重启系统',
    'overviewPage.panelHostShort': '宿主机',
    'overviewPage.panelHostHint': '当前服务器正在运行 Seamark',
  },
};

export default messages;
