import * as React from 'react';

import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { CurrentPasswordField } from '../../components/CurrentPasswordField';
import { FormConfirmDialog } from '../../components/FormConfirmDialog';
import { StepUpFields } from '../../components/StepUp/StepUpFields';
import { useStepUp } from '../../components/StepUp/useStepUp';

interface EmailChangeDialogProps {
  open: boolean;
  onClose: () => void;
  /** What is being changed: an email change (with or without a new password), or only the password. */
  change?: 'email' | 'password';
  /** Step up as well (`users.me.credentials`): two-factor authentication is on and the account
   * has it set up. Without it the change takes the current password alone. */
  requiresStepUp: boolean;
  /** The current password typed in the password section, if any, so it is not asked twice. */
  initialPassword?: string;
  /** Sends the profile update with the current password, and the step-up token when
   * `requiresStepUp`; resolves to an error message to show, or `undefined` once the change went
   * through (or failed in a way the form shows itself). */
  onConfirm: (credentials: {
    currentPassword: string;
    reauthToken?: string;
  }) => Promise<ConfirmError | undefined>;
  loading?: boolean;
}

/** Where a refusal is shown: under the current password, or in the step-up's slot. */
type ConfirmError = { field: 'currentPassword' | 'stepUp'; message: string };

/**
 * Confirms a sign-in credential change (email or password) with the current password, plus a
 * step-up when two-factor authentication is set up. The current password is a field of the update
 * itself, as it is without two-factor authentication; the step-up is a token in its header.
 */
const EmailChangeDialog = ({
  open,
  onClose,
  change = 'email',
  requiresStepUp,
  initialPassword = '',
  onConfirm,
  loading = false,
}: EmailChangeDialogProps) => {
  const { formatMessage } = useIntl();
  const [password, setPassword] = React.useState(initialPassword);
  const [error, setError] = React.useState<string>();
  const stepUp = useStepUp('users.me.credentials', { enabled: requiresStepUp });
  const inFlightRef = React.useRef(false);

  React.useEffect(() => {
    if (open) {
      setPassword(initialPassword);
      setError(undefined);
      stepUp.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `stepUp` is a new object each render
  }, [open, initialPassword]);

  const canSubmit = password.length > 0 && (!requiresStepUp || stepUp.canSubmit);

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (inFlightRef.current || !canSubmit) {
      return;
    }
    inFlightRef.current = true;
    setError(undefined);
    try {
      let reauthToken: string | undefined;
      if (requiresStepUp) {
        reauthToken = (await stepUp.requestToken()) ?? undefined;
        if (!reauthToken) {
          return;
        }
      }
      const refusal = await onConfirm({
        currentPassword: password,
        ...(reauthToken ? { reauthToken } : {}),
      });
      if (refusal?.field === 'stepUp' && requiresStepUp) {
        stepUp.setError(refusal.message);
      } else if (refusal) {
        setError(refusal.message);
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
      loading={loading || stepUp.isBusy}
      onSubmit={handleSubmit}
      fields={
        <>
          <CurrentPasswordField value={password} onChange={setPassword} error={error} />
          {requiresStepUp ? <StepUpFields stepUp={stepUp} /> : null}
        </>
      }
    >
      <Typography>
        {change === 'password'
          ? formatMessage({
              id: 'Settings.profile.form.password.confirm.intro.code',
              defaultMessage: 'Confirm your current password, then confirm it is you.',
            })
          : requiresStepUp
            ? formatMessage({
                id: 'Settings.profile.form.email.confirm.intro.code',
                defaultMessage:
                  'Confirm your current password, then confirm it is you. Your previous address gets a message about the change.',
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
export type { ConfirmError };
