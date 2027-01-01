import type { ExtraMessageModule } from '../extra';

/**
 * Operations workbench copy: events, logs, and diagnostics. Only keys that are
 * not already present in the base dictionaries live here; shared wording is
 * reused from `common.*`, `eventsPage.*`, `logsPage.*`, and `debugPage.*`.
 */
const operations: ExtraMessageModule = {
  en: {
    // Events workbench
    'activity.trigger.system': 'System',
    'ops.events.filters': 'Event filters',
    'ops.events.moreFilters': 'Filters',
    'ops.events.hideFilters': 'Hide filters',
    'ops.events.from': 'From',
    'ops.events.to': 'To',
    'ops.events.clearFilters': 'Clear filters',
    'ops.events.resourceType': 'Resource type',
    'ops.events.resourceId': 'Resource ID',
    'ops.events.autoOpenFailed': 'Unable to open the linked event',
    'ops.events.detailTitle': 'Event details',
    'ops.events.listLabel': 'Event list',
    'ops.events.pagination': 'Event pages',
    'ops.events.pageSize': 'Showing up to {count} events per page',

    // Log workbench
    'ops.logs.filters': 'Log filters',
    'ops.logs.clearFilters': 'Clear filters',
    'ops.logs.listLabel': 'Log list',
    'ops.logs.pagination': 'Log pages',
    'ops.logs.pageSize': 'Showing up to {count} log lines per page',
    // Log detail / correlation context
    'logsPage.correlationOperation': 'Related operation: {id}',
    'logsPage.correlationExecution': 'Related execution: {id}',
    'logsPage.copyMessage': 'Copy message',
    'logsPage.downloadLine': 'Download log line',
    'logsPage.filterByEvent': 'Filter to this event ID',

    // Diagnostics
    'ops.debug.tabsLabel': 'Diagnostics sections',
    'ops.debug.snapshotAt': 'Snapshot time',
    'ops.debug.pollInterval': 'Auto refresh every {seconds}s',
    'ops.debug.pprofSwitch': 'Enable local pprof server',
    'ops.debug.pprofUpdating': 'Updating pprof status…',
    'ops.debug.noTables': 'No tables reported for this database.',
    'ops.debug.phase': 'Phase',
    'ops.debug.startedAt': 'Started',
    'ops.debug.finishedAt': 'Finished',
  },
  'zh-CN': {
    // Events workbench
    'activity.trigger.system': '系统',
    'ops.events.filters': '事件筛选',
    'ops.events.moreFilters': '筛选',
    'ops.events.hideFilters': '收起筛选',
    'ops.events.from': '开始时间',
    'ops.events.to': '结束时间',
    'ops.events.clearFilters': '清除筛选',
    'ops.events.resourceType': '资源类型',
    'ops.events.resourceId': '资源 ID',
    'ops.events.autoOpenFailed': '无法打开关联事件',
    'ops.events.detailTitle': '事件详情',
    'ops.events.listLabel': '事件列表',
    'ops.events.pagination': '事件分页',
    'ops.events.pageSize': '每页最多显示 {count} 条事件',

    // Log workbench
    'ops.logs.filters': '日志筛选',
    'ops.logs.clearFilters': '清除筛选',
    'ops.logs.listLabel': '日志列表',
    'ops.logs.pagination': '日志分页',
    'ops.logs.pageSize': '每页最多显示 {count} 行日志',
    // 日志详情与关联上下文
    'logsPage.correlationOperation': '关联操作：{id}',
    'logsPage.correlationExecution': '关联执行：{id}',
    'logsPage.copyMessage': '复制消息',
    'logsPage.downloadLine': '下载日志行',
    'logsPage.filterByEvent': '仅看此事件 ID',

    // Diagnostics
    'ops.debug.tabsLabel': '诊断分区',
    'ops.debug.snapshotAt': '快照时间',
    'ops.debug.pollInterval': '每 {seconds} 秒自动刷新',
    'ops.debug.pprofSwitch': '启用本地 pprof 服务',
    'ops.debug.pprofUpdating': '正在更新 pprof 状态…',
    'ops.debug.noTables': '该数据库未报告数据表。',
    'ops.debug.phase': '阶段',
    'ops.debug.startedAt': '开始时间',
    'ops.debug.finishedAt': '结束时间',
  },
};

export default operations;
