import { createIntl } from 'react-intl';

import en from '../../translations/en.json';
import ja from '../../translations/ja.json';
import { getTranslationWithLegacyId, prefixPluginTranslations } from '../translations';

const messages = prefixPluginTranslations({ ...en, ...ja }, 'content-manager');

describe('Content Manager translations', () => {
  it('uses the Japanese bulk publish title even with English fallback messages', () => {
    const { formatMessage } = createIntl({ locale: 'ja', messages });

    expect(
      formatMessage({ id: 'content-manager.containers.ListPage.selectedEntriesModal.title' })
    ).toBe('エントリーを公開');
  });

  it('uses the plugin translation unless the old ID is overridden', () => {
    const id = 'preview.copy.label';
    const custom: Record<string, string> = { ...messages, [id]: '校正用リンクをコピー' };

    expect(messages[getTranslationWithLegacyId(messages, id)]).toBe('プレビューリンクをコピー');
    expect(custom[getTranslationWithLegacyId(custom, id)]).toBe('校正用リンクをコピー');
  });

  it('keeps a custom search label local to the Content Manager', () => {
    const defaults = { 'global.search': '検索' };
    const custom = { ...defaults, 'search.placeholder': '記事を検索' };

    expect(getTranslationWithLegacyId(defaults, 'search.placeholder', 'global.search')).toBe(
      'global.search'
    );
    expect(getTranslationWithLegacyId(custom, 'search.placeholder', 'global.search')).toBe(
      'search.placeholder'
    );
  });
});
