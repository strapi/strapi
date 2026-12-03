import { Flex, Tooltip } from '@strapi/design-system';
import { Lock } from '@strapi/icons';
import { useIntl } from 'react-intl';

import { getTranslationKey } from '../../../utils/translations';

interface ReadOnlyIndicatorProps {
  readOnly?: boolean;
  /** Why the item is read-only, from the server; shown on hover */
  reason?: string;
}

/** A lock next to the name of an item the user can see but not change */
export const ReadOnlyIndicator = ({ readOnly, reason }: ReadOnlyIndicatorProps) => {
  const { formatMessage } = useIntl();

  if (!readOnly) {
    return null;
  }

  const label =
    reason ||
    formatMessage({
      id: getTranslationKey('list.read-only'),
      defaultMessage: 'Read-only',
    });

  return (
    <Tooltip label={label}>
      <Flex shrink={0} paddingLeft={1}>
        <Lock width="1.2rem" height="1.2rem" fill="neutral500" role="img" aria-label={label} />
      </Flex>
    </Tooltip>
  );
};
