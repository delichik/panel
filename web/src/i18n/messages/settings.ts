import type { ExtraMessageModule } from '../extra';

/**
 * Settings v3 copy. Legacy `settingsPage.*` / `appearance.*` keys live in the
 * base dictionary; only new keys introduced by the rebuilt settings page are
 * declared here.
 */
const messages: ExtraMessageModule = {
  en: {
    'settingsPage.description': 'Runtime, security, notifications, certificates, and branding. Changes auto-save.',
    'settingsPage.sectionDescriptions.general': 'Runtime behavior, access security, and system settings for the control panel.',
    'settingsPage.sectionDescriptions.security': 'Login failure limits, SSH access retention, and the JWT signing secret.',
    'settingsPage.sectionDescriptions.system': 'Login page text and server variable definitions.',

    'settingsPage.validation.required': 'This field is required.',
    'settingsPage.validation.wholeNumber': 'Enter a whole number.',
    'settingsPage.validation.min': 'Value must be at least {min}.',
    'settingsPage.validation.max': 'Value must be at most {max}.',
    'settingsPage.validation.panelDomain': 'Enter a domain or host name without a scheme or path.',
    'settingsPage.validation.email': 'Enter a valid email address.',
    'settingsPage.validation.agentBaseUrl': 'Enter an http(s) URL without a trailing slash.',
    'settingsPage.validation.scheduleTime': 'Enter a time between 00:00 and 23:59.',
    'settingsPage.validation.loginTitleRequired': 'Enter a login page title.',
    'settingsPage.validation.variablesSyntax': 'Line {line}: use the KEY=value format.',
    'settingsPage.validation.variablesDuplicate': 'Line {line}: variable {key} is defined more than once.',

    'settingsPage.permissionRequired': 'You do not have permission to change this section.',
    'settingsPage.tlsCertificatesLoadFailed': 'Failed to load the panel TLS certificates.',
    'settingsPage.versionLoadFailed': 'Failed to check the panel version.',
    'settingsPage.variablesLoadFailed': 'Failed to load server variables.',
    'settingsPage.refreshFailed': 'Failed to refresh settings.',

    'settingsPage.confirm.jwt-secret.checkbox': 'I understand that all existing sessions will be invalidated.',
    'settingsPage.confirm.system-certificate.impact': 'Replaces the managed Agent certificate; outdated servers may temporarily disconnect.',
    'settingsPage.systemCertificateFingerprint': 'Fingerprint',
    'settingsPage.systemCertificateBuiltIn': 'Built-in',

    'settingsPage.certificateStatus.valid': 'Valid',
    'settingsPage.certificateStatus.expired': 'Expired',
    'settingsPage.certificateStatus.expiring': 'Expiring soon',
    'settingsPage.certificateStatus.expiring_soon': 'Expiring soon',
    'settingsPage.certificateStatus.warning': 'Needs attention',
    'settingsPage.certificateStatus.renewing': 'Renewing',

    'settingsPage.autoUpdate.runNowNoPermission': 'You do not have permission to run the automatic update.',
    'settingsPage.autoUpdate.runStatus.queued': 'Queued',
    'settingsPage.autoUpdate.runStatus.success': 'Succeeded',
    'settingsPage.autoUpdate.runStatus.error': 'Failed',
    'settingsPage.autoUpdate.runStatus.partial': 'Partially completed',
    'settingsPage.autoUpdate.runStatus.warning': 'Completed with warnings',
    'settingsPage.backupKindFilter': 'Backup type filter',
    'settingsPage.backupKindSystem': 'System backup',
    'settingsPage.backupKindApplication': 'Application backup',
    'settingsPage.backupKindAll': 'All backup types',
    'settingsPage.backupScheduleTimezone': 'Browser time zone: {tz}',
    'settingsPage.backupMoreActions': 'More backup actions',
    'settingsPage.backupRecordActions': 'Backup actions for {name}',
    'settingsPage.webdav.passwordNewPlaceholder': 'Enter a new password',
    'settingsPage.webdav.enableFirst': 'Enable the WebDAV service first',
    'settingsPage.webdav.mountDisabled': 'Enable this mount directory first',
  },
  'zh-CN': {
    'settingsPage.description': '运行、安全、通知、证书与品牌设置，修改后自动保存。',
    'settingsPage.sectionDescriptions.general': '控制面板的运行行为、访问安全与系统设置。',
    'settingsPage.sectionDescriptions.security': '登录失败限制、SSH 访问保留策略与 JWT 签名密钥。',
    'settingsPage.sectionDescriptions.system': '登录页文案与服务器变量定义。',

    'settingsPage.validation.required': '此项为必填项。',
    'settingsPage.validation.wholeNumber': '请输入整数。',
    'settingsPage.validation.min': '值不能小于 {min}。',
    'settingsPage.validation.max': '值不能大于 {max}。',
    'settingsPage.validation.panelDomain': '请输入不含协议和路径的域名或主机名。',
    'settingsPage.validation.email': '请输入有效的电子邮箱地址。',
    'settingsPage.validation.agentBaseUrl': '请输入以 http(s) 开头且末尾不带斜杠的 URL。',
    'settingsPage.validation.scheduleTime': '请输入 00:00 至 23:59 之间的时间。',
    'settingsPage.validation.loginTitleRequired': '请输入登录页标题。',
    'settingsPage.validation.variablesSyntax': '第 {line} 行：请使用 KEY=value 格式。',
    'settingsPage.validation.variablesDuplicate': '第 {line} 行：变量 {key} 重复定义。',

    'settingsPage.permissionRequired': '你没有权限修改此分区。',
    'settingsPage.tlsCertificatesLoadFailed': '加载面板 TLS 证书失败。',
    'settingsPage.versionLoadFailed': '检查面板版本失败。',
    'settingsPage.variablesLoadFailed': '加载服务器变量失败。',
    'settingsPage.refreshFailed': '刷新设置失败。',

    'settingsPage.confirm.jwt-secret.checkbox': '我了解现有会话将全部失效。',
    'settingsPage.confirm.system-certificate.impact': '将替换系统托管 Agent 证书，未更新的服务器可能短暂断连。',
    'settingsPage.systemCertificateFingerprint': '指纹',
    'settingsPage.systemCertificateBuiltIn': '内置',

    'settingsPage.certificateStatus.valid': '有效',
    'settingsPage.certificateStatus.expired': '已过期',
    'settingsPage.certificateStatus.expiring': '即将过期',
    'settingsPage.certificateStatus.expiring_soon': '即将过期',
    'settingsPage.certificateStatus.warning': '需关注',
    'settingsPage.certificateStatus.renewing': '续期中',

    'settingsPage.autoUpdate.runNowNoPermission': '你没有权限立即运行自动更新。',
    'settingsPage.autoUpdate.runStatus.queued': '排队中',
    'settingsPage.autoUpdate.runStatus.success': '成功',
    'settingsPage.autoUpdate.runStatus.error': '失败',
    'settingsPage.autoUpdate.runStatus.partial': '部分完成',
    'settingsPage.autoUpdate.runStatus.warning': '完成但有警告',
    'settingsPage.backupKindFilter': '备份类型筛选',
    'settingsPage.backupKindSystem': '系统备份',
    'settingsPage.backupKindApplication': '应用备份',
    'settingsPage.backupKindAll': '全部备份类型',
    'settingsPage.backupScheduleTimezone': '浏览器时区：{tz}',
    'settingsPage.backupMoreActions': '更多备份操作',
    'settingsPage.backupRecordActions': '{name} 的备份操作',
    'settingsPage.webdav.passwordNewPlaceholder': '输入新密码',
    'settingsPage.webdav.enableFirst': '请先启用 WebDAV 服务',
    'settingsPage.webdav.mountDisabled': '请先启用此挂载目录',
  },
};

export default messages;
