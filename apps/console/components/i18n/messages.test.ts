import { describe, expect, it } from 'vitest';

import { CONSOLE_LOCALE, t } from './messages';

describe('Console messages', () => {
  it('uses Simplified Chinese for shared interface messages', () => {
    expect(CONSOLE_LOCALE).toBe('zh-CN');
    expect(t('nav.blog')).toBe('文章');
    expect(t('nav.tweets')).toBe('短帖');
    expect(t('mdx.toolbar.source')).toBe('源码');
  });

  it('inserts values into status messages', () => {
    expect(t('blog.articleCount', { count: 0 })).toBe('0 篇');
  });
});
