import * as React from 'react';

import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { CurrentPasswordField } from '../../../../../components/CurrentPasswordField';
import { FormConfirmDialog } from '../../../../../components/FormConfirmDialog';
import { StepUpFields } from '../../../../../components/StepUp/StepUpFields';
import { useStepUp } from '../../../../../components/StepUp/useStepUp';

import type { Data } from '@strapi/types';

/** Where a refusal is shown: under the password, or in the step-up's slot. */
type CredentialChangeError = { field: 'currentPassword' | 'stepUp'; message: string };

interface CredentialChangeDialogProps {
  open: boolean;
  /** Called when the dialog is dismissed (Cancel, Escape). */
  onClose: () => void;
  /** The user whose credentials change, which the step-up names. */
  userId: Data.ID;
  /** Ask for the acting admin's password: false for an admin who signs in only through SSO. */
  requiresPassword: boolean;
  /**
   * Step up as well (`users.credentials`): two-factor authentication is on and the acting admin
   * has a second factor, or has no local password.
   */
  requiresStepUp: boolean;
  /** The change includes the user's roles, which two-factor authentication confirms like a
   * credential change. Only changes the wording. */
  changesRoles?: boolean;
  /**
   * Sends the change with the acting admin's password and the step-up token, as required.
   * Resolves to a refusal to show, or to `undefined` once the change went through (or failed in a
   * way the page shows itself).
   */
  onConfirm: (credentials: {
    currentPassword?: string;
    reauthToken?: string;
  }) => Promise<CredentialChangeError | undefined>;
  loading?: boolean;
}

/**
 * Confirms a change to a user's email or password (and, with two-factor authentication on, roles) with the password of the admin making it, plus
 * a step-up when two-factor authentication asks that admin for one. The password is a field of
 * the update itself; the step-up is a token in its header.
 *
 * Render it outside the page form: React bubbles a submit event along the component tree, through
 * the dialog's portal, so a dialog inside a form would also submit that form. The submit handler
 * stops propagation as well.
 */
/** The dialog's opening line: what changes, and what confirming it asks for. */
const introMessage = (changesRoles: boolean, requiresPassword: boolean) => {
  if (changesRoles) {
    return requiresPassword
      ? {
          id: 'Settings.permissions.users.form.credentials.confirm.intro.roles',
          defaultMessage:
            "You are changing this user's roles, email or password. Enter your password to confirm.",
        }
      : {
          id: 'Settings.permissions.users.form.credentials.confirm.intro.roles.stepUp',
          defaultMessage:
            "You are changing this user's roles, email or password. Confirm it is you.",
        };
  }

  return requiresPassword
    ? {
        id: 'Settings.permissions.users.form.credentials.confirm.intro',
        defaultMessage:
          "You are changing this user's email or password. Enter your password to confirm.",
      }
    : {
        id: 'Settings.permissions.users.form.credentials.confirm.intro.stepUp',
        defaultMessage: "You are changing this user's email or password. Confirm it is you.",
      };
};

const CredentialChangeDialog = ({
  open,
  onClose,
  userId,
  requiresPassword,
  requiresStepUp,
  changesRoles = false,
  onConfirm,
  loading = false,
}: CredentialChangeDialogProps) => {
  const { formatMessage } = useIntl();
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string>();
  const stepUp = useStepUp('users.credentials', { subjectId: userId, enabled: requiresStepUp });
  const inFlightRef = React.useRef(false);

  React.useEffect(() => {
    if (open) {
      setPassword('');
      setError(undefined);
      stepUp.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `stepUp` is a new object each render
  }, [open]);

  const canSubmit =
    (!requiresPassword || password.length > 0) && (!requiresStepUp || stepUp.canSubmit);

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    event?.stopPropagation();
    // The click and the native submit can both fire; the second one is ignored.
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
        ...(requiresPassword ? { currentPassword: password } : {}),
        ...(reauthToken ? { reauthToken } : {}),
      });
      if (refusal && requiresStepUp && (refusal.field === 'stepUp' || !requiresPassword)) {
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
      title={formatMessage({
        id: 'Settings.permissions.users.form.credentials.confirm.title',
        defaultMessage: 'Confirm this change',
      })}
      confirmLabel={formatMessage({
        id: 'app.components.Button.confirm',
        defaultMessage: 'Confirm',
      })}
      variant="default"
      iconTone="primary"
      canSubmit={canSubmit}
      loading={loading || stepUp.isBusy}
      onSubmit={handleSubmit}
      fields={
        <>
          {requiresPassword ? (
            <CurrentPasswordField
              value={password}
              onChange={setPassword}
              label={formatMessage({
                id: 'Settings.permissions.users.form.credentials.confirm.password',
                defaultMessage: 'Your password',
              })}
              error={error}
            />
          ) : null}
          {requiresStepUp ? <StepUpFields stepUp={stepUp} /> : null}
        </>
      }
    >
      <Typography>{formatMessage(introMessage(changesRoles, requiresPassword))}</Typography>
    </FormConfirmDialog>
  );
};

export { CredentialChangeDialog };
export type { CredentialChangeDialogProps, CredentialChangeError };
