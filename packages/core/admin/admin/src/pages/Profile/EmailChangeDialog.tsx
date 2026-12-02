import * as React from 'react';

import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { FormConfirmDialog } from '../../components/FormConfirmDialog';

import { CredentialFields } from './CredentialFields';

interface EmailChangeDialogProps {
  open: boolean;
  onClose: () => void;
  /** What is being changed: an email change (with or without a new password), or only the password. */
  change?: 'email' | 'password';
  /** Ask for a second-factor code as well: the feature is on and the account has it set up. */
  requiresCode: boolean;
  /** The current password typed in the password section, if any, so it is not asked twice. */
  initialPassword?: string;
  /** Sends the profile update with these credentials; resolves to an error message to show, or
   * `undefined` once the change went through (or failed in a way the form shows itself). */
  onConfirm: (credentials: {
    currentPassword: string;
    code?: string;
  }) => Promise<string | undefined>;
  loading?: boolean;
}

/**
 * Confirms a sign-in credential change (email or password) with the current password, and a code
 * when two-factor authentication is set up: the same credentials, fields and dialog as the other
 * re-authenticated profile actions.
 */
const EmailChangeDialog = ({
  open,
  onClose,
  change = 'email',
  requiresCode,
  initialPassword = '',
  onConfirm,
  loading = false,
}: EmailChangeDialogProps) => {
  const { formatMessage } = useIntl();
  const [password, setPassword] = React.useState(initialPassword);
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string>();
  const inFlightRef = React.useRef(false);

  React.useEffect(() => {
    if (open) {
      setPassword(initialPassword);
      setCode('');
      setError(undefined);
    }
  }, [open, initialPassword]);

  const canSubmit = password.length > 0 && (!requiresCode || code.trim().length >= 6);

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (inFlightRef.current || !canSubmit) {
      return;
    }
    inFlightRef.current = true;
    setError(undefined);
    try {
      const message = await onConfirm({
        currentPassword: password,
        ...(requiresCode ? { code: code.trim() } : {}),
      });
      if (message) {
        setCode('');
        setError(message);
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  return (
    <FormConfirmDialog
      open={open}
      onClose={onClose}
      title={
        change === 'password'
          ? formatMessage({
              id: 'Settings.profile.form.password.confirm.title',
              defaultMessage: 'Confirm your password change',
            })
          : formatMessage({
              id: 'Settings.profile.form.email.confirm.title',
              defaultMessage: 'Confirm your email change',
            })
      }
      confirmLabel={
        change === 'password'
          ? formatMessage({
              id: 'Settings.profile.form.password.confirm.submit',
              defaultMessage: 'Change password',
            })
          : formatMessage({
              id: 'Settings.profile.form.email.confirm.submit',
              defaultMessage: 'Change email',
            })
      }
      variant="default"
      iconTone="primary"
      canSubmit={canSubmit}
      loading={loading}
      onSubmit={handleSubmit}
      fields={
        <CredentialFields
          password={password}
          onPasswordChange={setPassword}
          code={code}
          onCodeChange={setCode}
          requiresCode={requiresCode}
          error={error}
        />
      }
    >
      <Typography>
        {change === 'password'
          ? formatMessage({
              id: 'Settings.profile.form.password.confirm.intro.code',
              defaultMessage:
                'Confirm your current password and a code from your authenticator app or an unused recovery code.',
            })
          : requiresCode
            ? formatMessage({
                id: 'Settings.profile.form.email.confirm.intro.code',
                defaultMessage:
                  'Confirm your password and a code from your authenticator app or an unused recovery code. Your previous address gets a message about the change.',
              })
            : formatMessage({
                id: 'Settings.profile.form.email.confirm.intro',
                defaultMessage:
                  'Confirm your password. Your previous address gets a message about the change.',
              })}
      </Typography>
    </FormConfirmDialog>
  );
};

export { EmailChangeDialog };
