import * as React from 'react';

import {
  Button,
  Flex,
  IconButton,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { Trash } from '@strapi/icons';
import { useIntl } from 'react-intl';

import { MAX_PASSKEYS_PER_USER, type Passkey } from '../../../../shared/contracts/mfa';
import { ErrorMessage } from '../../components/ErrorMessage';
import { useMfaErrorMessage } from '../../hooks/useMfaErrorMessage';
import { useGetPasskeysQuery } from '../../services/mfa';
import { MFA_DATE_TIME_FORMAT } from '../../utils/mfaDates';
import { passkeyAvailability } from '../../utils/webauthn';

import { AddPasskeyDialog } from './AddPasskeyDialog';
import { ActionRow, ActionsTd, ActionsTh, MfaBlockHeader } from './MfaBlock';
import { RemovePasskeyDialog } from './RemovePasskeyDialog';

/**
 * The WebAuthn credentials this user can sign in with instead of typing a code, inside
 * the profile's Two-factor section. `TwoFactorSection` renders this only for an enrolled account
 * while the organisation allows passkeys, so nothing here re-checks either.
 *
 * Only four fields ever reach the client (`shared/contracts/mfa.ts` `Passkey`), and there is no
 * rename: the name is captured once in `AddPasskeyDialog`. Removing one costs the same password
 * and live code that adding one does: a session alone must not be able to strip a factor the
 * holder may be relying on. Removing the last factor of an account with no authenticator app is a
 * disable, and `RemovePasskeyDialog` says so.
 *
 * `passkeyAvailability()` gates the Add button only. Existing rows stay listed and removable
 * where a ceremony cannot run: a user who registered a passkey elsewhere must still be able to
 * take it away from here. It distinguishes a browser that genuinely cannot do WebAuthn from a
 * panel served over plain http, which is the far likelier cause on a self-hosted instance and
 * needs an entirely different fix.
 *
 * The Add button is also hidden at `MAX_PASSKEYS_PER_USER`: the server spends the password AND a
 * live code (`assertPasswordAndFactor` in `passkeyRegistrationOptions`) before it ever checks the
 * cap, so offering a button that can only be refused burns a factor attempt on a guaranteed
 * rejection.
 */
const Passkeys = () => {
  const { formatMessage, formatDate } = useIntl();
  const toMessage = useMfaErrorMessage();
  const { data: passkeys = [], isLoading, error } = useGetPasskeysQuery();
  const [addOpen, setAddOpen] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<Passkey | undefined>();

  // Keeps the error, empty and table states mutually exclusive: a stale, previously-successful
  // array must not render the table underneath an error. `TrustedDevices.tsx` derives the same way.
  const hasPasskeys = !error && passkeys.length > 0;
  const availability = passkeyAvailability();
  const supported = availability === 'available';
  const atCap = passkeys.length >= MAX_PASSKEYS_PER_USER;

  const dateTime = (value: string) => formatDate(value, MFA_DATE_TIME_FORMAT);

  if (isLoading) {
    return null;
  }

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <MfaBlockHeader
        title={formatMessage({
          id: 'Settings.profile.form.section.mfa.passkeys.title',
          defaultMessage: 'Passkeys',
        })}
        description={formatMessage({
          id: 'Settings.profile.form.section.mfa.passkeys.description',
          defaultMessage:
            'A passkey logs you in with your device instead of a code, and cannot be used on a look-alike site. Your password is still required every time.',
        })}
        action={
          supported && !atCap ? (
            <Button variant="secondary" onClick={() => setAddOpen(true)}>
              {formatMessage({
                id: 'Settings.profile.form.section.mfa.passkeys.add',
                defaultMessage: 'Add a passkey',
              })}
            </Button>
          ) : (
            <Typography variant="pi" textColor="neutral600">
              {availability === 'insecure-context'
                ? formatMessage({
                    id: 'Settings.profile.form.section.mfa.passkeys.insecure',
                    defaultMessage:
                      'Passkeys need the admin panel to be served over HTTPS. This page is not, so your device will not offer them.',
                  })
                : !supported
                  ? formatMessage({
                      id: 'Settings.profile.form.section.mfa.passkeys.unsupported',
                      defaultMessage: 'This device does not support passkeys.',
                    })
                  : formatMessage(
                      {
                        id: 'Settings.profile.form.section.mfa.passkeys.cap',
                        defaultMessage:
                          'You have reached the limit of {max} passkeys. Remove one to add another.',
                      },
                      { max: MAX_PASSKEYS_PER_USER }
                    )}
            </Typography>
          )
        }
      />
      {error ? <ErrorMessage error={toMessage(error)} /> : null}
      {!error && !hasPasskeys ? (
        <Typography textColor="neutral600">
          {formatMessage({
            id: 'Settings.profile.form.section.mfa.passkeys.empty',
            defaultMessage: 'No passkeys. Add one to log in with your device instead of a code.',
          })}
        </Typography>
      ) : null}
      {hasPasskeys ? (
        <Table colCount={4} rowCount={passkeys.length}>
          <Thead>
            <Tr>
              <Th>
                <Typography variant="sigma">
                  {formatMessage({
                    id: 'Settings.profile.form.section.mfa.passkeys.name',
                    defaultMessage: 'Name',
                  })}
                </Typography>
              </Th>
              <Th>
                <Typography variant="sigma">
                  {formatMessage({
                    id: 'Settings.profile.form.section.mfa.passkeys.added',
                    defaultMessage: 'Added',
                  })}
                </Typography>
              </Th>
              <Th>
                <Typography variant="sigma">
                  {formatMessage({
                    id: 'Settings.sessions.lastActiveAt',
                    defaultMessage: 'Last used',
                  })}
                </Typography>
              </Th>
              <ActionsTh>
                <Typography variant="sigma">
                  {formatMessage({ id: 'Settings.sessions.actions', defaultMessage: 'Actions' })}
                </Typography>
              </ActionsTh>
            </Tr>
          </Thead>
          <Tbody>
            {passkeys.map((passkey) => (
              <ActionRow key={passkey.id}>
                <Td>
                  <Typography textColor="neutral800">{passkey.name}</Typography>
                </Td>
                <Td>
                  <Typography textColor="neutral800">{dateTime(passkey.createdAt)}</Typography>
                </Td>
                <Td>
                  <Typography textColor="neutral800">
                    {passkey.lastUsedAt
                      ? dateTime(passkey.lastUsedAt)
                      : formatMessage({
                          id: 'Settings.profile.form.section.mfa.passkeys.neverUsed',
                          defaultMessage: 'Not yet',
                        })}
                  </Typography>
                </Td>
                <ActionsTd>
                  <Flex justifyContent="end" data-row-action>
                    <IconButton
                      label={formatMessage(
                        {
                          id: 'Settings.profile.form.section.mfa.passkeys.delete',
                          defaultMessage: 'Remove {name}',
                        },
                        { name: passkey.name }
                      )}
                      variant="ghost"
                      onClick={() => setPendingRemoval(passkey)}
                    >
                      <Trash />
                    </IconButton>
                  </Flex>
                </ActionsTd>
              </ActionRow>
            ))}
          </Tbody>
        </Table>
      ) : null}
      <AddPasskeyDialog open={addOpen} onClose={() => setAddOpen(false)} />
      <RemovePasskeyDialog passkey={pendingRemoval} onClose={() => setPendingRemoval(undefined)} />
    </Flex>
  );
};

export { Passkeys };
