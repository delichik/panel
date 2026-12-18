import type { ExtraMessageModule } from '../extra';

/**
 * Image registries page additions. Base `registriesPage.*` / `routes.registries.*`
 * keys live in `src/i18n/index.ts`; only genuinely new copy belongs here.
 */
const messages: ExtraMessageModule = {
  en: {
    'registriesPage.description':
      'Manage the registries used to resolve and pull application images. The registry with the longest matching prefix is used.',
    'registriesPage.add': 'Add registry',
    'registriesPage.editDefaultTitle': 'Edit default registry',
    'registriesPage.editDefaultDescription':
      'Docker Hub is built in. Its prefix is fixed and it cannot be deleted; you can still adjust TLS, credentials and the default acceleration mirror.',
    'registriesPage.formDescription':
      'Credentials and CA certificates are sent to the agent only for the duration of a single image check or pull.',
    'registriesPage.tableLabel': 'Image registries',
    'registriesPage.columnRegistry': 'Registry',
    'registriesPage.columnEndpoint': 'Endpoint',
    'registriesPage.columnAuth': 'Authentication',
    'registriesPage.columnMirror': 'Acceleration',
    'registriesPage.columnUpdated': 'Updated',
    'registriesPage.count': '{count} registries',
    'registriesPage.countFiltered': '{count} of {total} registries',
    'registriesPage.empty': 'No image registries yet',
    'registriesPage.emptyHint': 'Add a registry by prefix so images from private or mirrored registries can be pulled.',
    'registriesPage.searchEmptyTitle': 'No matching registries',
    'registriesPage.searchEmptyHint': 'No registry matches “{query}”. Try a name, prefix or mirror host.',
    'registriesPage.clearSearch': 'Clear search',
    'registriesPage.verifyTls': 'TLS verified',
    'registriesPage.credentialAssigned': 'Assigned credential',
    'registriesPage.credentialUsername': 'Username',
    'registriesPage.credentialPassword': 'Password',
    'registriesPage.credentialHint':
      'Only password credentials with image registry usage are listed. Leave anonymous when the registry does not require authentication.',
    'registriesPage.credentialsUnavailable':
      'The credential list is unavailable right now. Existing references are shown by ID only; editing still keeps them.',
    'registriesPage.readOnlyTitle': 'Read-only access',
    'registriesPage.readOnlyDescription':
      'You can view registries and test connections. Adding, editing and deleting requires the registries.manage permission.',
    'registriesPage.permissionDeniedTitle': 'No access to image registries',
    'registriesPage.permissionDeniedDescription':
      'Your account needs the registries.view permission to open this page.',
    'registriesPage.testOk': 'Connection succeeded',
    'registriesPage.testAnonymousNote':
      'The registry answered without authentication. Protected repositories may still fail to pull until a credential is assigned.',
    'registriesPage.testBadgeOk': 'Connected · {latency} ms',
    'registriesPage.testBadgeFailed': 'Failed',
    'registriesPage.testResultTitle': 'Connection test · {name}',
    'registriesPage.testResultFailedTitle': 'Connection test failed · {name}',
    'registriesPage.testResultPrimary': 'Registry',
    'registriesPage.testResultMirror': 'Acceleration mirror',
    'registriesPage.testLatency': '{latency} ms',
    'registriesPage.testAuthenticated': 'Authenticated',
    'registriesPage.testAnonymous': 'Anonymous',
    'registriesPage.prefixHint':
      'Bare host[:port] with an optional path, for example harbor.local:5000/team. No scheme, query or whitespace.',
    'registriesPage.prefixLockedHint': 'The built-in docker.io prefix is fixed and cannot be changed.',
    'registriesPage.schemeHint': 'Use HTTP only for trusted local mirrors; credentials sent over HTTP are not encrypted.',
    'registriesPage.insecureHint': 'Does not validate the server certificate. Use only for trusted internal registries.',
    'registriesPage.caCertHint':
      "PEM bundle used to verify the registry's TLS certificate. Leave empty to use the system trust store.",
    'registriesPage.caCertDisabledBySkip': 'Certificate verification is skipped, so the custom CA is not sent.',
    'registriesPage.mirrorHint':
      'Docker Hub only. When the mirror fails, pulls fall back to the official registry directly.',
    'registriesPage.mirrorEndpointHint': 'Bare host[:port] of the acceleration mirror, for example mirror.example.com.',
    'registriesPage.mirrorCredential': 'Mirror credential',
    'registriesPage.mirrorCredentialHint':
      'Optional separate credential. Docker Hub credentials are never sent to the mirror.',
    'registriesPage.mirrorInsecureHint': 'Does not validate the mirror certificate.',
    'registriesPage.mirrorCaCertHint': "PEM bundle used to verify the mirror's TLS certificate.",
    'registriesPage.mirrorPrivacyNote':
      'Docker Hub credentials are never sent to the acceleration mirror. If the mirror fails, the official registry is used directly.',
    'registriesPage.saveErrorTitle': 'Unable to save registry',
    'registriesPage.deleteImpact':
      'Applications that reference this registry will no longer be able to pull images by its prefix.',
    'registriesPage.deleteDefaultHint': 'The built-in default registry cannot be deleted.',
    'registriesPage.deleteConflict':
      '“{name}” could not be deleted because it is still the built-in default registry or is in use.',
    'registriesPage.unsavedTitle': 'Discard unsaved changes?',
    'registriesPage.unsavedBody':
      'Your edits to this registry have not been saved. Closing the form will discard them.',
    'registriesPage.unsavedDiscard': 'Discard changes',
    'registriesPage.unsavedKeep': 'Keep editing',
    'registriesPage.validation.fixErrors': 'Check the highlighted fields and try again.',
    'registriesPage.validation.prefixDuplicate':
      'Another registry already uses this prefix. Prefixes must be unique.',
    'registriesPage.validation.prefixInvalid':
      'Enter a valid host[:port][/path], such as harbor.local:5000/team.',
    'registriesPage.validation.prefixScheme':
      'Remove the scheme (https:// or http://); choose it with the Scheme field instead.',
    'registriesPage.validation.prefixQuery': 'Remove the query string or fragment from the prefix.',
    'registriesPage.validation.prefixSegment':
      'The prefix cannot start or end with a slash or contain empty path segments.',
    'registriesPage.validation.prefixWhitespace': 'The prefix cannot contain spaces.',
    'registriesPage.validation.prefixUserinfo': 'Do not include credentials inside the prefix.',
    'registriesPage.validation.mirrorScheme':
      'Enter only the mirror host and optional port; choose the scheme with the Scheme field.',
    'registriesPage.validation.mirrorInvalid':
      'Enter a valid mirror host[:port], such as mirror.example.com.',
    'registriesPage.validation.caCertInvalid':
      'Paste a PEM certificate including the BEGIN CERTIFICATE and END CERTIFICATE lines.',
  },
  'zh-CN': {
    'registriesPage.description':
      '管理用于解析和拉取应用镜像的镜像仓库。按最长路径边界前缀匹配生效的仓库。',
    'registriesPage.add': '添加镜像仓库',
    'registriesPage.editDefaultTitle': '编辑默认镜像仓库',
    'registriesPage.editDefaultDescription':
      'Docker Hub 为内置仓库，前缀固定且不可删除；仍可调整 TLS、凭据和默认加速镜像。',
    'registriesPage.formDescription':
      '凭据与 CA 证书仅在单次镜像检查或拉取期间下发给 Agent，Agent 不长期保存。',
    'registriesPage.tableLabel': '镜像仓库列表',
    'registriesPage.columnRegistry': '镜像仓库',
    'registriesPage.columnEndpoint': '访问端点',
    'registriesPage.columnAuth': '认证方式',
    'registriesPage.columnMirror': '加速镜像',
    'registriesPage.columnUpdated': '更新时间',
    'registriesPage.count': '共 {count} 个镜像仓库',
    'registriesPage.countFiltered': '显示 {count} / {total} 个镜像仓库',
    'registriesPage.empty': '暂无镜像仓库',
    'registriesPage.emptyHint': '按前缀添加镜像仓库后，即可拉取私有或加速仓库中的镜像。',
    'registriesPage.searchEmptyTitle': '没有匹配的镜像仓库',
    'registriesPage.searchEmptyHint': '没有与“{query}”匹配的镜像仓库，请尝试名称、前缀或加速地址。',
    'registriesPage.clearSearch': '清除搜索',
    'registriesPage.verifyTls': '校验证书',
    'registriesPage.credentialAssigned': '已分配凭据',
    'registriesPage.credentialUsername': '用户名',
    'registriesPage.credentialPassword': '密码',
    'registriesPage.credentialHint': '仅列出适用场景包含镜像仓库的密码凭据；仓库无需认证时请保持匿名。',
    'registriesPage.credentialsUnavailable': '凭据列表暂时不可用，现有引用仅显示 ID；保存时仍会保留。',
    'registriesPage.readOnlyTitle': '只读访问',
    'registriesPage.readOnlyDescription': '你可以查看镜像仓库并测试连接；新增、编辑和删除需要 registries.manage 权限。',
    'registriesPage.permissionDeniedTitle': '无权访问镜像仓库',
    'registriesPage.permissionDeniedDescription': '你的账号需要 registries.view 权限才能打开此页面。',
    'registriesPage.testOk': '连接成功',
    'registriesPage.testAnonymousNote': '仓库在未认证情况下响应；受保护仓库在分配凭据前仍可能拉取失败。',
    'registriesPage.testBadgeOk': '已连接 · {latency} ms',
    'registriesPage.testBadgeFailed': '连接失败',
    'registriesPage.testResultTitle': '连接测试 · {name}',
    'registriesPage.testResultFailedTitle': '连接测试失败 · {name}',
    'registriesPage.testResultPrimary': '镜像仓库',
    'registriesPage.testResultMirror': '加速镜像',
    'registriesPage.testLatency': '{latency} ms',
    'registriesPage.testAuthenticated': '已认证',
    'registriesPage.testAnonymous': '匿名',
    'registriesPage.prefixHint': '仅填写主机[:端口]及可选路径，例如 harbor.local:5000/team；不要包含协议、查询串或空白。',
    'registriesPage.prefixLockedHint': '内置 docker.io 仓库的前缀固定，不可修改。',
    'registriesPage.schemeHint': '仅对可信的本地镜像仓库使用 HTTP；通过 HTTP 发送的凭据不会被加密。',
    'registriesPage.insecureHint': '不校验服务端证书，仅用于可信的内部镜像仓库。',
    'registriesPage.caCertHint': '用于校验仓库 TLS 证书的 PEM 证书包；留空时使用系统信任库。',
    'registriesPage.caCertDisabledBySkip': '已跳过证书校验，不会下发自定义 CA。',
    'registriesPage.mirrorHint': '仅对 Docker Hub 生效。加速失败时会自动回退到官方直连。',
    'registriesPage.mirrorEndpointHint': '加速镜像的主机[:端口]，例如 mirror.example.com。',
    'registriesPage.mirrorCredential': '加速凭据',
    'registriesPage.mirrorCredentialHint': '可选的独立加速凭据；官方 docker.io 凭据绝不发往加速镜像。',
    'registriesPage.mirrorInsecureHint': '不校验加速镜像证书。',
    'registriesPage.mirrorCaCertHint': '用于校验加速镜像 TLS 证书的 PEM 证书包。',
    'registriesPage.mirrorPrivacyNote': '官方 docker.io 凭据绝不会发往加速镜像；加速失败时回退官方直连。',
    'registriesPage.saveErrorTitle': '无法保存镜像仓库',
    'registriesPage.deleteImpact': '引用该仓库的应用将无法再按此前缀拉取镜像。',
    'registriesPage.deleteDefaultHint': '内置默认仓库不可删除。',
    'registriesPage.deleteConflict': '“{name}”仍为内置默认仓库或正在使用，无法删除。',
    'registriesPage.unsavedTitle': '放弃未保存的修改？',
    'registriesPage.unsavedBody': '此镜像仓库的修改尚未保存，关闭表单将丢失这些修改。',
    'registriesPage.unsavedDiscard': '放弃修改',
    'registriesPage.unsavedKeep': '继续编辑',
    'registriesPage.validation.fixErrors': '请检查标出的字段后重试。',
    'registriesPage.validation.prefixDuplicate': '已有其他镜像仓库使用此前缀，前缀必须唯一。',
    'registriesPage.validation.prefixInvalid': '请输入合法的主机[:端口][/路径]，例如 harbor.local:5000/team。',
    'registriesPage.validation.prefixScheme': '请移除协议（https:// 或 http://），改为在“协议”字段中选择。',
    'registriesPage.validation.prefixQuery': '请移除前缀中的查询串或片段。',
    'registriesPage.validation.prefixSegment': '前缀不能以斜杠开头或结尾，也不能包含空路径段。',
    'registriesPage.validation.prefixWhitespace': '前缀不能包含空白字符。',
    'registriesPage.validation.prefixUserinfo': '请勿在前缀中包含凭据信息。',
    'registriesPage.validation.mirrorScheme': '加速地址仅填写主机和可选端口，协议请在“协议”字段中选择。',
    'registriesPage.validation.mirrorInvalid': '请输入合法的加速主机[:端口]，例如 mirror.example.com。',
    'registriesPage.validation.caCertInvalid': '请粘贴包含 BEGIN CERTIFICATE 与 END CERTIFICATE 行的 PEM 证书。',
  },
};

export default messages;
