import * as React from 'react';

import { WarningCircle } from '@strapi/icons';
import { styled } from 'styled-components';

const StyledWarning = styled(WarningCircle)<{ $neutral?: boolean; $primary?: boolean }>`
  width: 24px;
  height: 24px;

  path {
    fill: ${({ theme, $neutral, $primary }) => {
      if ($neutral) {
        return theme.colors.neutral500;
      }
      return $primary ? theme.colors.primary600 : theme.colors.danger600;
    }};
  }
`;

/**
 * @internal The red warning icon `ConfirmDialog` shows by default, for dialogs composed to look
 * like it. Its own module so `export * from './components/ConfirmDialog'` in the package entry does
 * not publish it. `neutral` greys it, for a dialog whose action is not available yet; `primary`
 * swaps the red for the primary colour, for a dialog whose action is not negative.
 */
const ConfirmDialogIcon = ({
  neutral,
  primary,
  ...props
}: React.ComponentPropsWithoutRef<typeof WarningCircle> & {
  neutral?: boolean;
  primary?: boolean;
}) => (
  // The rest of the props carry what `Dialog.Body` sets on its icon, such as its size.
  <StyledWarning {...props} $neutral={neutral} $primary={primary} />
);

export { ConfirmDialogIcon };
