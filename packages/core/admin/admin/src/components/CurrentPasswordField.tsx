import * as React from 'react';

import { Field, TextInput } from '@strapi/design-system';
import { useIntl } from 'react-intl';

interface CurrentPasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** "Current password" by default. */
  label?: React.ReactNode;
  /** A refusal of the password. The field takes focus each time a new one arrives. */
  error?: string;
}

/**
 * The current password that confirms an email or password change, on the profile and on another
 * user's page. It is a body field of that request, separate from any step-up.
 */
const CurrentPasswordField = ({ value, onChange, label, error }: CurrentPasswordFieldProps) => {
  const { formatMessage } = useIntl();
  const ref = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (error) {
      ref.current?.focus();
    }
  }, [error]);

  return (
    <Field.Root name="currentPassword" required error={error}>
      <Field.Label>
        {label ??
          formatMessage({
            id: 'Settings.profile.form.section.mfa.enrol.password.label',
            defaultMessage: 'Current password',
          })}
      </Field.Label>
      <TextInput
        ref={ref}
        type="password"
        autoComplete="current-password"
        value={value}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      />
      <Field.Error />
    </Field.Root>
  );
};

export { CurrentPasswordField };
export type { CurrentPasswordFieldProps };
