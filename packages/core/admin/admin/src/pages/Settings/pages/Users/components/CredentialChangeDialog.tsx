import * as React from 'react';

import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { FormConfirmDialog } from '../../../../../components/FormConfirmDialog';
import { CredentialFields } from '../../../../Profile/CredentialFields';

interface CredentialChangeDialogProps {
  open: boolean;
  /** Called when the dialog is dismissed (Cancel, Escape). */
  onClose: () => void;
  /**
   * Sends the change with the acting admin's password. Resolves to an error message to show under
   * the field, or to `undefined` once the change went through (or failed in a way the page shows
   * itself).
   */
  onConfirm: (currentPassword: string) => Promise<string | undefined>;
  loading?: boolean;
}

/**
 * Confirms a change to a user's email or password with the password of the admin making it. Built
 * on the profile's re-authentication dialog and fields, without the code: changing another user's
 * credentials asks for the password alone.
 *
 * Render it outside the page form: React bubbles a submit event along the component tree, through
 * the dialog's portal, so a dialog inside a form would also submit that form. The submit handler
 * stops propagation as well.
 */
const CredentialChangeDialog = ({
  open,
  onClose,
  onConfirm,
  loading = false,
}: CredentialChangeDialogProps) => {
  const { formatMessage } = useIntl();
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string>();
  const inFlightRef = React.useRef(false);

  React.useEffect(() => {
    if (open) {
      setPassword('');
      setError(undefined);
    }
  }, [open]);

  const canSubmit = password.length > 0;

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
      const message = await onConfirm(password);
      if (message) {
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
      loading={loading}
      onSubmit={handleSubmit}
      fields={
        <CredentialFields
          password={password}
          onPasswordChange={setPassword}
          code=""
          onCodeChange={() => {}}
          requiresCode={false}
          passwordLabel={formatMessage({
            id: 'Settings.permissions.users.form.credentials.confirm.password',
            defaultMessage: 'Your password',
          })}
          error={error}
        />
      }
    >
      <Typography>
        {formatMessage({
          id: 'Settings.permissions.users.form.credentials.confirm.intro',
          defaultMessage:
            "You are changing this user's email or password. Enter your password to confirm.",
        })}
      </Typography>
    </FormConfirmDialog>
  );
};

export { CredentialChangeDialog };
export type { CredentialChangeDialogProps };
