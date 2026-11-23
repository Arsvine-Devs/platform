export { BLOG_LOCALES } from '@/lib/admin-api/contracts';
export type { BlogLocale } from '@/lib/admin-api/contracts';

import type { BlogLocale } from '@/lib/admin-api/contracts';

const localeLabels: Record<BlogLocale, string> = {
  'zh-CN': '简体中文',
  'zh-TW': '繁体中文',
  en: '英语',
  ja: '日语',
  ru: '俄语',
  fr: '法语',
};

export function getLocaleLabel(locale: BlogLocale) {
  return localeLabels[locale];
}
