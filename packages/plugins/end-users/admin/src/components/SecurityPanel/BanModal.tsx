import * as React from 'react';

import { Form, UnsavedChangesModal, useField } from '@strapi/admin/strapi-admin';
import {
  Button,
  DateTimePicker,
  Field,
  Flex,
  Modal,
  Textarea,
  Typography,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { getTranslation } from '../../utils/getTranslation';
import { SelectField } from '../FormFields';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest reason the server keeps */
const MAX_REASON_LENGTH = 500;

/** How long a ban lasts: `never` has no end, a number is days, `custom` is a date the admin picks */
const DURATIONS = ['never', '1', '7', '30', 'custom'] as const;

type Duration = (typeof DURATIONS)[number];

interface BanModalProps {
  open: boolean;
  onClose: () => void;
  /** Bans the user. Resolves `true` when the ban was made, and the modal then closes. */
  onBan: (ban: { reason?: string; expiresAt?: string }) => Promise<boolean>;
}

interface BanValues {
  reason: string;
  duration: Duration;
  /** The picked end of a custom ban, as a date-time */
  endsAt: string;
}

const INITIAL_VALUES: BanValues = { reason: '', duration: 'never', endsAt: '' };

const EndsAtField = ({ label }: { label: string }) => {
  const field = useField<string>('endsAt');

  return (
    <Field.Root name="endsAt" error={field.error}>
      <Field.Label>{label}</Field.Label>
      <DateTimePicker
        aria-label={label}
        value={field.value ? new Date(field.value) : undefined}
        minDate={new Date()}
        onChange={(date?: Date) => field.onChange('endsAt', date ? date.toISOString() : '')}
        onClear={() => field.onChange('endsAt', '')}
      />
      <Field.Error />
    </Field.Root>
  );
};

const ReasonField = ({ label, hint, placeholder }: Record<string, string>) => {
  const field = useField<string>('reason');

  return (
    <Field.Root name="reason" error={field.error} hint={hint}>
      <Field.Label>{label}</Field.Label>
      <Textarea
        rows={2}
        maxLength={MAX_REASON_LENGTH}
        placeholder={placeholder}
        value={field.value ?? ''}
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
          field.onChange('reason', event.target.value)
        }
      />
      <Field.Hint />
      <Field.Error />
    </Field.Root>
  );
};

/** The duration's select, and under `Custom` the date and time the ban ends on */
const DurationFields = () => {
  const { formatMessage } = useIntl();
  const duration = useField<Duration>('duration');

  const labels: Record<Duration, string> = {
    never: formatMessage({
      id: getTranslation('security-panel.ban.never'),
      defaultMessage: 'Indefinitely',
    }),
    '1': formatMessage({
      id: getTranslation('security-panel.ban.one-day'),
      defaultMessage: '1 day',
    }),
    '7': formatMessage({
      id: getTranslation('security-panel.ban.seven-days'),
      defaultMessage: '7 days',
    }),
    '30': formatMessage({
      id: getTranslation('security-panel.ban.thirty-days'),
      defaultMessage: '30 days',
    }),
    custom: formatMessage({
      id: getTranslation('security-panel.ban.custom'),
      defaultMessage: 'Custom',
    }),
  };

  return (
    <>
      <SelectField
        name="duration"
        label={formatMessage({
          id: getTranslation('security-panel.ban.duration'),
          defaultMessage: 'Ban duration',
        })}
        options={DURATIONS.map((value) => ({ value, label: labels[value] }))}
      />
      {duration.value === 'custom' && (
        <EndsAtField
          label={formatMessage({
            id: getTranslation('security-panel.ban.ends-on'),
            defaultMessage: 'Ban ends on',
          })}
        />
      )}
    </>
  );
};

/** Asks why a user is banned and for how long. The Ban user button is the confirmation. */
const BanModal = ({ open, onClose, onBan }: BanModalProps) => {
  const { formatMessage } = useIntl();

  const handleBan = async (
    { reason, duration, endsAt }: BanValues,
    helpers: { setErrors: (errors: Record<string, string>) => void }
  ) => {
    const trimmed = reason.trim();
    let expiresAt: string | undefined;

    if (duration === 'custom') {
      // The picker keeps the date it was given; the end must still be ahead when asking
      if (!endsAt || new Date(endsAt).getTime() <= Date.now()) {
        helpers.setErrors({
          endsAt: formatMessage({
            id: getTranslation('security-panel.ban.ends-on-past'),
            defaultMessage: 'Choose a date and time in the future.',
          }),
        });

        return;
      }

      expiresAt = new Date(endsAt).toISOString();
    } else if (duration !== 'never') {
      expiresAt = new Date(Date.now() + Number(duration) * DAY_MS).toISOString();
    }

    const banned = await onBan({
      ...(trimmed !== '' && { reason: trimmed }),
      ...(expiresAt && { expiresAt }),
    });

    if (banned) {
      onClose();
    }
  };

  return (
    <UnsavedChangesModal open={open} onOpenChange={(isOpen: boolean) => !isOpen && onClose()}>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {formatMessage({
              id: getTranslation('security-panel.ban.title'),
              defaultMessage: 'Ban user',
            })}
          </Modal.Title>
        </Modal.Header>
        <Form method="POST" initialValues={INITIAL_VALUES} onSubmit={handleBan}>
          {({ isSubmitting }) => (
            <>
              <Modal.Body>
                <Flex direction="column" alignItems="stretch" gap={4}>
                  <Typography textColor="neutral600">
                    {formatMessage({
                      id: getTranslation('security-panel.ban.intro'),
                      defaultMessage:
                        'The user will be signed out of all their sessions and will not be able to sign in until the ban ends.',
                    })}
                  </Typography>
                  <DurationFields />
                  <ReasonField
                    label={formatMessage({
                      id: getTranslation('security-panel.ban.reason'),
                      defaultMessage: 'Reason (optional)',
                    })}
                    placeholder={formatMessage({
                      id: getTranslation('security-panel.ban.reason-placeholder'),
                      defaultMessage: 'Why is this user banned?',
                    })}
                    hint={formatMessage({
                      id: getTranslation('security-panel.ban.reason-hint'),
                      defaultMessage: 'The reason will only be visible in the Strapi admin panel.',
                    })}
                  />
                </Flex>
              </Modal.Body>
              <Modal.Footer>
                <Modal.Close>
                  <Button variant="tertiary" type="button">
                    {formatMessage({
                      id: 'app.components.Button.cancel',
                      defaultMessage: 'Cancel',
                    })}
                  </Button>
                </Modal.Close>
                <Button variant="danger" type="submit" loading={isSubmitting}>
                  {formatMessage({
                    id: getTranslation('security-panel.ban.confirm'),
                    defaultMessage: 'Ban user',
                  })}
                </Button>
              </Modal.Footer>
            </>
          )}
        </Form>
      </Modal.Content>
    </UnsavedChangesModal>
  );
};

export { BanModal };
export type { BanModalProps };
