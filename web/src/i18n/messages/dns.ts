import type { ExtraMessageModule } from '../extra';

/**
 * DNS page copy added during the v3 rewrite. Keys that already exist in the
 * base dictionary (`dnsPage.*`) are reused by the page and intentionally not
 * duplicated here.
 */
const messages: ExtraMessageModule = {
  en: {
    'dnsPage.refreshRecords': 'Refresh records',
    'dnsPage.recordsRefreshAccepted': 'Record sync accepted: {taskId}',
    'dnsPage.recordsRefreshAcceptedWithoutId': 'Record sync requested.',
    'dnsPage.manageRecords': 'Manage records',
    'dnsPage.domainSecret': 'Domain secret',
    'dnsPage.domainName': 'Domain name',
    'dnsPage.recordName': 'Name',
    'dnsPage.recordNamePlaceholder': '@ or subdomain',
    'dnsPage.recordValue': 'Value',
    'dnsPage.ttl': 'TTL',
    'dnsPage.ttlHint': 'Seconds; leave blank to use 300.',
    'dnsPage.proxyHint': 'Only A, AAAA, and CNAME records can be proxied through Cloudflare.',
    'dnsPage.snapshotAt': 'Snapshot: {time}',
    'dnsPage.searchDomainsPlaceholder': 'Search domains by name',
    'dnsPage.validationTokenRequired': 'API token is required.',
    'dnsPage.validationTtl': 'TTL must be a whole number of 0 or more seconds.',
    'dnsPage.deleteFailed': 'Unable to delete. The object was kept.',
    'dnsPage.domainNotFound': 'The selected domain was not found.',
    'dnsPage.recordsRefreshing': 'Syncing records…',
    'dnsPage.recordsRefreshFailed': 'Record sync failed: {message}',
  },
  'zh-CN': {
    'dnsPage.refreshRecords': '刷新记录',
    'dnsPage.recordsRefreshAccepted': '记录同步已接受：{taskId}',
    'dnsPage.recordsRefreshAcceptedWithoutId': '已请求同步记录。',
    'dnsPage.manageRecords': '管理记录',
    'dnsPage.domainSecret': '域名密钥',
    'dnsPage.domainName': '域名',
    'dnsPage.recordName': '名称',
    'dnsPage.recordNamePlaceholder': '@ 或子域名',
    'dnsPage.recordValue': '值',
    'dnsPage.ttl': 'TTL',
    'dnsPage.ttlHint': '单位秒；留空默认 300。',
    'dnsPage.proxyHint': '仅 A、AAAA 和 CNAME 记录可经 Cloudflare 代理。',
    'dnsPage.snapshotAt': '快照：{time}',
    'dnsPage.searchDomainsPlaceholder': '按域名名称搜索',
    'dnsPage.validationTokenRequired': 'API 令牌为必填项。',
    'dnsPage.validationTtl': 'TTL 必须为不小于 0 的整数秒。',
    'dnsPage.deleteFailed': '删除失败，对象已保留。',
    'dnsPage.domainNotFound': '未找到所选域名。',
    'dnsPage.recordsRefreshing': '正在同步记录…',
    'dnsPage.recordsRefreshFailed': '记录同步失败：{message}',
  },
};

export default messages;
