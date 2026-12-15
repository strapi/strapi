import { createIntl } from 'react-intl';

import ja from '../../../../../../translations/ja.json';
import { prefixPluginTranslations } from '../../../../../../utils/translations';
import { formatBlockMove } from '../utils/formatBlockMove';

describe('formatBlockMove', () => {
  it('announces the destination and total in Japanese order', () => {
    const { formatMessage } = createIntl({
      locale: 'ja',
      messages: prefixPluginTranslations(ja, 'content-manager'),
    });

    expect(formatBlockMove(formatMessage, 'body', [0], [1], 5)).toBe(
      'body.1を移動しました。エディター内の移動先は5件中2番目です。'
    );
  });

  it('keeps the item and position placeholders for existing translations', () => {
    const { formatMessage } = createIntl({
      locale: 'en',
      messages: { 'content-manager.components.Blocks.dnd.reorder': '{item} to {position}' },
    });

    expect(formatBlockMove(formatMessage, 'body', [0, 1], [1, 1], 5)).toBe('body.1,1 to 2,1 of 5');
  });
});
