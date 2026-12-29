import * as React from 'react';

import { type ButtonProps } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { StepUpDialog } from '../../../../../components/StepUp/StepUpDialog';

import type { StepUpAction } from '../../../../../../../shared/contracts/mfa';
import type { Data } from '@strapi/types';

interface ConfirmDowngradeDialogProps {
  open: boolean;
  onClose: () => void;
  /** The step-up the change spends: `security-settings.downgrade` by default. */
  action?: StepUpAction;
  /** The user acted on, for an action on another user. */
  subjectId?: Data.ID;
  /**
   * Performs the change with a fresh step-up token. Resolves `undefined` on success (the parent
   * then closes the dialog) or a message to show, in which case the dialog stays open and the next
   * try obtains a new token.
   */
  onConfirm: (reauthToken: string) => Promise<string | undefined>;
  /** Overrides the heading, which by default names lowering two-factor requirements. */
  title?: string;
  /**
   * What the change is about to do, shown above the step-up. The Security page passes the copy of
   * the kind of downgrade it is (or of each, when a save combines several).
   */
  description?: React.ReactNode;
  /** Overrides the confirm button, "Lower requirements" by default. */
  confirmLabel?: string;
  /** The confirm button's variant: `danger-light`, like `ConfirmDialog`, by default. */
  variant?: ButtonProps['variant'];
  /** The colour the warning icon takes once the step-up is filled in: red by default. */
  iconTone?: 'danger' | 'primary';
}

/**
 * Confirms a change that lowers protection, with a step-up (`StepUpDialog`): a security settings
 * downgrade on the Security page (lowering two-factor enforcement, letting browsers skip the code
 * for longer, or turning passkeys off, in any combination one save holds), or an action that
 * lowers another user's protection from their page (unlock, reset, removing their passkeys).
 *
 * The step-up asks for what the account can give (a second factor, the password, or a recent
 * login for single sign-on accounts), and the server refuses the change without the token.
 */
const ConfirmDowngradeDialog = ({
  open,
  onClose,
  action = 'security-settings.downgrade',
  subjectId,
  onConfirm,
  title,
  description,
  confirmLabel,
  variant,
  iconTone,
}: ConfirmDowngradeDialogProps) => {
  const { formatMessage } = useIntl();

  return (
    <StepUpDialog
      open={open}
      onClose={onClose}
      action={action}
      subjectId={subjectId}
      onConfirm={onConfirm}
      title={
        title ??
        formatMessage({
          id: 'Settings.security.mfa.downgrade.title',
          defaultMessage: 'Lower two-factor requirements?',
        })
      }
      confirmLabel={
        confirmLabel ??
        formatMessage({
          id: 'Settings.security.mfa.downgrade.confirm',
          defaultMessage: 'Lower requirements',
        })
      }
      variant={variant}
      iconTone={iconTone}
    >
      {description}
    </StepUpDialog>
  );
};

export { ConfirmDowngradeDialog };
export type { ConfirmDowngradeDialogProps };
