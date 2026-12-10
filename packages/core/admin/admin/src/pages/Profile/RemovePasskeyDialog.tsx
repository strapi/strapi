import * as React from 'react';

import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { type Passkey } from '../../../../shared/contracts/mfa';
import { FormConfirmDialog } from '../../components/FormConfirmDialog';
import { useNotification } from '../../features/Notifications';
import { useMfaErrorMessage } from '../../hooks/useMfaErrorMessage';
import { useDeletePasskeyMutation, useGetMfaStatusQuery } from '../../services/mfa';

import { CredentialFields } from './CredentialFields';

interface RemovePasskeyDialogProps {
  /** The passkey being removed, or `undefined` when the dialog is closed. */
  passkey?: Passkey;
  onClose: () => void;
}

/**
 * Removing a passkey costs the password and a live code, exactly as adding one does.
 *
 * It is destructive and irreversible for the credential named, and a session alone must not be
 * enough to take away a factor the holder may be relying on when their phone is elsewhere. The
 * server enforces this; this dialog is how the credentials get collected. On an account with no
 * authenticator app the code is a recovery code, and removing the last passkey disables two-factor
 * authentication, which the dialog says before it happens.
 */
const RemovePasskeyDialog = ({ passkey, onClose }: RemovePasskeyDialogProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const toMessage = useMfaErrorMessage();

  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string | undefined>();

  // Re-entrancy guard, as `AddPasskeyDialog` has: the submit is awaited and the button is a
  // destructive one, so a double click must not send two deletes.
  const inFlightRef = React.useRef(false);
  const [submitting, setSubmitting] = React.useState(false);

  const [deletePasskey, { reset: resetDelete }] = useDeletePasskeyMutation();
  const { data: status } = useGetMfaStatusQuery();
  // Read as an app holder until the status says otherwise: the server decides either way
  const hasTotp = status?.factors ? status.factors.totp !== null : true;
  const isLastFactor = !hasTotp && (status?.factors?.passkeys ?? 0) <= 1;

  const canSubmit = password.length > 0 && code.trim().length >= 6;

  const close = () => {
    setPassword('');
    setCode('');
    setError(undefined);
    resetDelete();
    onClose();
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (inFlightRef.current || !canSubmit || !passkey) {
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);
    setError(undefined);

    try {
      const res = await deletePasskey({ id: passkey.id, password, code: code.trim() });
      if ('error' in res) {
        setError(toMessage(res.error));
        return;
      }

      toggleNotification({
        type: 'success',
        message: formatMessage({
          id: 'Settings.profile.form.section.mfa.passkeys.delete.success',
          defaultMessage: 'Passkey removed.',
        }),
      });
      close();
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <FormConfirmDialog
      open={passkey !== undefined}
      onClose={close}
      title={formatMessage({
        id: 'Settings.profile.form.section.mfa.passkeys.delete.title',
        defaultMessage: 'Remove this passkey?',
      })}
      confirmLabel={formatMessage({
        id: 'Settings.profile.form.section.mfa.passkeys.delete.confirm',
        defaultMessage: 'Remove',
      })}
      canSubmit={canSubmit}
      loading={submitting}
      onSubmit={handleSubmit}
      fields={
        <CredentialFields
          password={password}
          onPasswordChange={setPassword}
          code={code}
          onCodeChange={setCode}
          error={error}
        />
      }
    >
      <Typography>
        {formatMessage(
          hasTotp
            ? {
                id: 'Settings.profile.form.section.mfa.passkeys.delete.intro',
                defaultMessage:
                  '{name} will no longer log you in. Your authenticator app is unaffected. Confirm your password and a code from it, or an unused recovery code.',
              }
            : isLastFactor
              ? {
                  id: 'Settings.profile.form.section.mfa.passkeys.delete.intro.last',
                  defaultMessage:
                    '{name} is your only passkey, so removing it disables two-factor authentication: your recovery codes and trusted devices are removed, and every other device logged in to this account will be logged out. Confirm your password and an unused recovery code.',
                }
              : {
                  id: 'Settings.profile.form.section.mfa.passkeys.delete.intro.passkeysOnly',
                  defaultMessage:
                    '{name} will no longer log you in. Your other passkeys are unaffected. Confirm your password and an unused recovery code.',
                },
          { name: passkey?.name ?? '' }
        )}
      </Typography>
    </FormConfirmDialog>
  );
};

export { RemovePasskeyDialog };
