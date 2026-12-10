import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { type Passkey } from '../../../../shared/contracts/mfa';
import { StepUpDialog } from '../../components/StepUp/StepUpDialog';
import { useNotification } from '../../features/Notifications';
import { useMfaErrorMessage } from '../../hooks/useMfaErrorMessage';
import { useDeletePasskeyMutation, useGetMfaStatusQuery } from '../../services/mfa';

interface RemovePasskeyDialogProps {
  /** The passkey being removed, or `undefined` when the dialog is closed. */
  passkey?: Passkey;
  onClose: () => void;
}

/**
 * Removing a passkey costs a step-up (`mfa.passkeys.remove`), exactly as adding one does.
 *
 * It is destructive and irreversible for the credential named, and a session alone must not be
 * enough to take away a factor the holder may be relying on when their phone is elsewhere. The
 * server enforces this; this dialog is how the step-up gets collected. Removing the last passkey
 * of an account with no authenticator app disables two-factor authentication, which the dialog
 * says before it happens.
 */
const RemovePasskeyDialog = ({ passkey, onClose }: RemovePasskeyDialogProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const toMessage = useMfaErrorMessage();

  const [deletePasskey, { reset: resetDelete }] = useDeletePasskeyMutation();
  const { data: status } = useGetMfaStatusQuery();
  // Read as an app holder until the status says otherwise: the server decides either way
  const hasTotp = status?.factors ? status.factors.totp !== null : true;
  const isLastFactor = !hasTotp && (status?.factors?.passkeys ?? 0) <= 1;

  const close = () => {
    resetDelete();
    onClose();
  };

  const handleConfirm = async (reauthToken: string) => {
    if (!passkey) {
      return undefined;
    }
    const res = await deletePasskey({ id: passkey.id, reauthToken });
    if ('error' in res) {
      return toMessage(res.error);
    }

    toggleNotification({
      type: 'success',
      message: formatMessage({
        id: 'Settings.profile.form.section.mfa.passkeys.delete.success',
        defaultMessage: 'Passkey removed.',
      }),
    });
    close();
    return undefined;
  };

  return (
    <StepUpDialog
      open={passkey !== undefined}
      onClose={close}
      action="mfa.passkeys.remove"
      onConfirm={handleConfirm}
      title={formatMessage({
        id: 'Settings.profile.form.section.mfa.passkeys.delete.title',
        defaultMessage: 'Remove this passkey?',
      })}
      confirmLabel={formatMessage({
        id: 'Settings.profile.form.section.mfa.passkeys.delete.confirm',
        defaultMessage: 'Remove',
      })}
    >
      <Typography>
        {formatMessage(
          hasTotp
            ? {
                id: 'Settings.profile.form.section.mfa.passkeys.delete.intro',
                defaultMessage:
                  '{name} will no longer log you in. Your authenticator app is unaffected. Confirm it is you to continue.',
              }
            : isLastFactor
              ? {
                  id: 'Settings.profile.form.section.mfa.passkeys.delete.intro.last',
                  defaultMessage:
                    '{name} is your only passkey, so removing it disables two-factor authentication: your recovery codes and trusted devices are removed, and every other device logged in to this account will be logged out. Confirm it is you to continue.',
                }
              : {
                  id: 'Settings.profile.form.section.mfa.passkeys.delete.intro.passkeysOnly',
                  defaultMessage:
                    '{name} will no longer log you in. Your other passkeys are unaffected. Confirm it is you to continue.',
                },
          { name: passkey?.name ?? '' }
        )}
      </Typography>
    </StepUpDialog>
  );
};

export { RemovePasskeyDialog };
