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
    'credentialsPage.validationSummary': 'Fix the highlighted fields before saving.',
    'credentialsPage.testUnavailableReason':
      'This credential is not referenced by any server, so it cannot be tested.',
    'credentialsPage.unsavedChangesTitle': 'Discard unsaved changes?',
    'credentialsPage.unsavedChangesDescription':
      'This form has unsaved changes. Leaving now will lose them.',
    'credentialsPage.discardChanges': 'Discard changes',
    'credentialsPage.keepEditing': 'Keep editing',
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
    'credentialsPage.validationSummary': '请先修正标记的字段再保存。',
    'credentialsPage.testUnavailableReason': '该凭据未被任何服务器引用，暂不可测试。',
    'credentialsPage.unsavedChangesTitle': '放弃未保存的修改？',
    'credentialsPage.unsavedChangesDescription': '当前表单有未保存的修改，离开后这些修改将丢失。',
    'credentialsPage.discardChanges': '放弃修改',
    'credentialsPage.keepEditing': '继续编辑',
  },
};

export default messages;
