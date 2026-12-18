import type { ExtraMessageModule } from '../extra';

/**
 * Credentials page additions. Base `credentialsPage.*` / `secrets.*` keys live
 * in `src/i18n/index.ts`; only genuinely new copy belongs here.
 */
const messages: ExtraMessageModule = {
  en: {
    'credentialsPage.tableLabel': 'Credentials',
    'credentialsPage.detailTitle': 'Credential details',
    'credentialsPage.revealDialogTitle': 'Secret & key material · {name}',
    'credentialsPage.referencesImpact': 'Move these servers or registries to another credential before deleting.',
    'credentialsPage.showSecret': 'Show {label}',
    'credentialsPage.hideSecret': 'Hide {label}',
    'credentialsPage.copySecret': 'Copy {label}',
    'credentialsPage.downloadSecret': 'Download {label}',
  },
  'zh-CN': {
    'credentialsPage.tableLabel': '凭据列表',
    'credentialsPage.detailTitle': '凭据详情',
    'credentialsPage.revealDialogTitle': '凭据内容 · {name}',
    'credentialsPage.referencesImpact': '删除前请先将这些服务器或镜像仓库改用其他凭据。',
    'credentialsPage.showSecret': '显示{label}',
    'credentialsPage.hideSecret': '隐藏{label}',
    'credentialsPage.copySecret': '复制{label}',
    'credentialsPage.downloadSecret': '下载{label}',
  },
};

export default messages;
