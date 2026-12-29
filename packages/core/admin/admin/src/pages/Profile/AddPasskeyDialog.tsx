import * as React from 'react';

import { startRegistration, type RegistrationResponseJSON } from '@simplewebauthn/browser';
import { Button, Field, Flex, Modal, TextInput, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { ErrorMessage } from '../../components/ErrorMessage';
import { StepUpFields } from '../../components/StepUp/StepUpFields';
import { useStepUp } from '../../components/StepUp/useStepUp';
import { useNotification } from '../../features/Notifications';
import { useMfaErrorMessage } from '../../hooks/useMfaErrorMessage';
import {
  usePasskeyRegistrationOptionsMutation,
  useRegisterPasskeyMutation,
} from '../../services/mfa';
import { ceremonyErrorKind } from '../../utils/webauthn';

interface AddPasskeyDialogProps {
  open: boolean;
  onClose: () => void;
}

/** The server refuses a name outside 1..50 characters after trimming; match it here. */
const NAME_MAX = 50;

/** How long a step-up token is reused for a retry after the browser prompt was cancelled: less
 * than its 90 second lifetime, so it is never sent once expired. */
const RETRY_TOKEN_MS = 60_000;

/**
 * Registers one passkey, in steps that must stay in this order.
 *
 * 1. A step-up for `mfa.passkeys.add` (`useStepUp`), as `/mfa/disable` takes one: the credential
 *    this authorises satisfies every future challenge on its own, so a session alone must not be
 *    enough to add one.
 * 2. `POST /mfa/passkeys/options` with that token, which the server checks without spending it.
 * 3. `startRegistration` in the browser. `excludeCredentials` makes re-registering the *same*
 *    authenticator fail here with `InvalidStateError`, which is why that case has its own message.
 * 4. `POST /mfa/passkeys` with the name, the response and the same token, which spends it.
 *
 * When the browser prompt is cancelled or fails, the token is still unspent, so a retry within a
 * minute reuses it rather than asking for another code. It lives in a ref of this dialog only and
 * is dropped on close, on success and on any refusal from the server.
 *
 * No `fixedCacheKey`, unlike the sibling dialogs. The mutations are still reset on close, because the options
 * response is not inert in the store: it holds a live, unspent registration challenge (300s TTL)
 * and the user's existing credential ids, and this dialog is mounted for the life of the Profile
 * page, so that entry would otherwise outlive every close.
 *
 * Submission mechanics follow `ReAuthDialog` (see its doc comment).
 */
const AddPasskeyDialog = ({ open, onClose }: AddPasskeyDialogProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const toMessage = useMfaErrorMessage();
  const [name, setName] = React.useState('');
  const stepUp = useStepUp('mfa.passkeys.add');
  const [error, setError] = React.useState<string>();
  // An unspent token kept for a retry after the browser prompt, see the doc comment
  const retryTokenRef = React.useRef<{ token: string; until: number } | null>(null);
  const [hasRetryToken, setHasRetryToken] = React.useState(false);
  // The ceremony itself is not an RTK mutation, so `isLoading` on either hook is false while the
  // browser prompt is up; this covers the whole three-step flow.
  const [submitting, setSubmitting] = React.useState(false);
  const inFlightRef = React.useRef(false);

  const [requestOptions, { reset: resetOptions }] = usePasskeyRegistrationOptionsMutation();
  const [registerPasskey, { reset: resetRegister }] = useRegisterPasskeyMutation();

  const trimmedName = name.trim();
  const canSubmit =
    trimmedName.length > 0 && trimmedName.length <= NAME_MAX && (hasRetryToken || stepUp.canSubmit);

  const dropRetryToken = () => {
    retryTokenRef.current = null;
    setHasRetryToken(false);
  };

  const reset = () => {
    setName('');
    stepUp.reset();
    dropRetryToken();
    setError(undefined);
    resetOptions();
    resetRegister();
  };

  const close = () => {
    reset();
    onClose();
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (inFlightRef.current || !canSubmit) {
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);
    setError(undefined);

    try {
      const kept = retryTokenRef.current;
      let reauthToken: string | null = kept && kept.until > Date.now() ? kept.token : null;
      if (!reauthToken) {
        dropRetryToken();
        reauthToken = await stepUp.requestToken();
      }
      if (!reauthToken) {
        return;
      }

      const optionsRes = await requestOptions({ reauthToken });
      if ('error' in optionsRes) {
        dropRetryToken();
        stepUp.setError(toMessage(optionsRes.error));
        return;
      }

      let registration: RegistrationResponseJSON;
      try {
        registration = await startRegistration({ optionsJSON: optionsRes.data });
      } catch (ceremonyError) {
        const kind = ceremonyErrorKind(ceremonyError);
        // The options request only checked the token, so a retry can reuse it for a while
        if (!retryTokenRef.current) {
          retryTokenRef.current = { token: reauthToken, until: Date.now() + RETRY_TOKEN_MS };
          setHasRetryToken(true);
        }
        if (kind === 'dismissed') {
          setError(
            formatMessage({
              id: 'Settings.profile.form.section.mfa.passkeys.add.dismissed',
              defaultMessage: 'Your device did not finish. Try again.',
            })
          );
        } else if (kind === 'already-registered') {
          setError(
            formatMessage({
              id: 'Settings.profile.form.section.mfa.passkeys.add.alreadyRegistered',
              defaultMessage: 'That device already has a passkey for this account.',
            })
          );
        } else {
          setError(
            formatMessage({
              id: 'Settings.profile.form.section.mfa.passkeys.add.failed',
              defaultMessage: 'Your device could not create a passkey. Try again.',
            })
          );
        }
        return;
      }

      const res = await registerPasskey({ name: trimmedName, registration, reauthToken });
      dropRetryToken();
      if ('error' in res) {
        setError(toMessage(res.error));
        return;
      }

      toggleNotification({
        type: 'success',
        message: formatMessage({
          id: 'Settings.profile.form.section.mfa.passkeys.add.success',
          defaultMessage: 'Passkey added.',
        }),
      });
      close();
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal.Root
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          close();
        }
      }}
    >
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {formatMessage({
              id: 'Settings.profile.form.section.mfa.passkeys.add.title',
              defaultMessage: 'Add a passkey',
            })}
          </Modal.Title>
        </Modal.Header>
        <form onSubmit={handleSubmit}>
          <Modal.Body>
            <Flex direction="column" alignItems="stretch" gap={4}>
              <ErrorMessage error={error} />
              <Typography>
                {formatMessage({
                  id: 'Settings.profile.form.section.mfa.passkeys.add.intro',
                  defaultMessage:
                    'Name the passkey and confirm it is you. Your device will then ask you to approve the new passkey.',
                })}
              </Typography>
              <Field.Root
                name="passkeyName"
                required
                hint={formatMessage({
                  id: 'Settings.profile.form.section.mfa.passkeys.add.name.hint',
                  defaultMessage: 'Something you will recognize, like "MacBook Touch ID".',
                })}
              >
                <Field.Label>
                  {formatMessage({
                    id: 'Settings.profile.form.section.mfa.passkeys.add.name.label',
                    defaultMessage: 'Passkey name',
                  })}
                </Field.Label>
                <TextInput
                  maxLength={NAME_MAX}
                  value={name}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
                />
                <Field.Hint />
              </Field.Root>
              {hasRetryToken ? null : <StepUpFields stepUp={stepUp} />}
            </Flex>
          </Modal.Body>
          <Modal.Footer>
            <Button type="button" variant="tertiary" onClick={close}>
              {formatMessage({ id: 'app.components.Button.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button
              type="submit"
              onClick={() => handleSubmit()}
              loading={submitting}
              disabled={!canSubmit}
            >
              {formatMessage({
                id: 'Settings.profile.form.section.mfa.passkeys.add.submit',
                defaultMessage: 'Add passkey',
              })}
            </Button>
          </Modal.Footer>
        </form>
      </Modal.Content>
    </Modal.Root>
  );
};

export { AddPasskeyDialog };
export type { AddPasskeyDialogProps };
