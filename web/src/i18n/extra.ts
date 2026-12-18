import type { Messages } from './index';

export interface ExtraMessageModule {
  en: Messages;
  'zh-CN': Messages;
}

const modules = import.meta.glob<{ default: ExtraMessageModule }>('./messages/*.ts', { eager: true });

export const extraMessages: { en: Messages; 'zh-CN': Messages } = {
  en: {},
  'zh-CN': {},
};

for (const mod of Object.values(modules)) {
  const extra = mod?.default;
  if (!extra) continue;
  Object.assign(extraMessages.en, extra.en);
  Object.assign(extraMessages['zh-CN'], extra['zh-CN']);
}
