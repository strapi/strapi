import { getTranslation } from '../../../../../../utils/translations';

import type { IntlShape } from 'react-intl';
import type { Path } from 'slate';

const displayPath = ([block, ...rest]: Path) => [block + 1, ...rest].join(',');

export const formatBlockMove = (
  formatMessage: IntlShape['formatMessage'],
  name: string,
  from: Path,
  to: Path,
  total: number
) =>
  formatMessage(
    {
      id: getTranslation('components.Blocks.dnd.reorder'),
      defaultMessage: '{item}, moved. New position in the editor: {position}.',
    },
    {
      item: `${name}.${displayPath(from)}`,
      position: formatMessage(
        {
          id: getTranslation('components.Blocks.dnd.position'),
          defaultMessage: '{index} of {total}',
        },
        { index: displayPath(to), total }
      ),
    }
  );
