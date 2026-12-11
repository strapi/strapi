import * as React from 'react';

import { Button, Flex, Modal, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { ErrorMessage } from '../../components/ErrorMessage';
import { FormConfirmDialog } from '../../components/FormConfirmDialog';
import { StepUpFields } from '../../components/StepUp/StepUpFields';
import { useStepUp } from '../../components/StepUp/useStepUp';
import { useNotification } from '../../features/Notifications';
import { useMfaErrorMessage } from '../../hooks/useMfaErrorMessage';
import {
  useAcknowledgeRecoveryCodesMutation,
  useDisableMfaMutation,
  useRegenerateRecoveryCodesMutation,
  useRemoveTotpMutation,
} from '../../services/mfa';

import { RecoveryCodes, RecoveryCodesDismissAlert } from './RecoveryCodes';

interface ReAuthDialogProps {
  open: boolean;
  onClose: () => void;
  intent: 'regenerate' | 'disable' | 'removeTotp';
}

/**
 * `fixedCacheKey`s for the three mutations below -- see `MFA_ENROL_CACHE_KEYS` in
 * `EnrolDialog.tsx` for the full rationale (store-global keys into `state.adminApi.mutations`).
 * Must not collide with `MFA_ENROL_CACHE_KEYS`.
 */
const MFA_REAUTH_CACHE_KEYS = {
  regenerate: 'mfa-reauth-regenerate',
  disable: 'mfa-reauth-disable',
  removeTotp: 'mfa-reauth-remove-totp',
  acknowledge: 'mfa-reauth-acknowledge',
} as const;

type Step = { name: 'form' } | { name: 'codes'; recoveryCodes: string[] };

const COPY = {
  regenerate: {
    title: {
      id: 'Settings.profile.form.section.mfa.regenerate.title',
      defaultMessage: 'Generate new recovery codes',
    },
    intro: {
      id: 'Settings.profile.form.section.mfa.regenerate.intro',
      defaultMessage:
        'Your current recovery codes stop working as soon as new ones are generated. Confirm it is you to continue.',
    },
    submit: {
      id: 'Settings.profile.form.section.mfa.regenerate.submit',
      defaultMessage: 'Generate new recovery codes',
    },
  },
  disable: {
    title: {
      id: 'Settings.profile.form.section.mfa.disable.title',
      defaultMessage: 'Disable two-factor authentication',
    },
    intro: {
      id: 'Settings.profile.form.section.mfa.disable.intro',
      defaultMessage:
        'Your passkeys, recovery codes and trusted devices will be removed, and every other device logged in to this account will be logged out. Confirm it is you to continue.',
    },
    submit: {
      id: 'Settings.profile.form.section.mfa.disable.submit',
      defaultMessage: 'Disable two-factor authentication',
    },
  },
  removeTotp: {
    title: {
      id: 'Settings.profile.form.section.mfa.removeTotp.title',
      defaultMessage: 'Remove authenticator app',
    },
    intro: {
      id: 'Settings.profile.form.section.mfa.removeTotp.intro',
      defaultMessage:
        'You will log in with a passkey instead of a code. Your passkeys and recovery codes stay. Confirm it is you to continue.',
    },
    submit: {
      id: 'Settings.profile.form.section.mfa.removeTotp.submit',
      defaultMessage: 'Remove authenticator app',
    },
  },
} as const;

const STEP_UP_ACTIONS = {
  regenerate: 'mfa.recovery-codes.regenerate',
  disable: 'mfa.disable',
  removeTotp: 'mfa.totp.remove',
} as const;

/**
 * Steps up (a second factor, see `useStepUp`), then regenerates the recovery codes, disables
 * two-factor authentication or removes the authenticator app, by `intent`.
 *
 * The footer button is `type="submit"` so Enter works, so a click runs both `onClick` and the
 * native submit in one tick: `inFlightRef` is the synchronous guard, since `isLoading` is still
 * stale for the second call.
 */
const ReAuthDialog = ({ open, onClose, intent }: ReAuthDialogProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const toMessage = useMfaErrorMessage();
  const [step, setStep] = React.useState<Step>({ name: 'form' });
  const stepUp = useStepUp(STEP_UP_ACTIONS[intent]);
  // The codes step's own refusals (the acknowledge request)
  const [error, setError] = React.useState<string>();
  // The regenerated codes replace the old set the moment they are issued, so the codes step guards
  // dismissal exactly as `EnrolDialog` does: closing before the box is ticked is refused.
  const [dismissBlocked, setDismissBlocked] = React.useState(false);
  const [codesSaved, setCodesSaved] = React.useState(false);
  // Synchronous re-entrancy guard for `handleSubmit`
  const inFlightRef = React.useRef(false);

  const [regenerateRecoveryCodes, { isLoading: isRegenerating, reset: resetRegenerate }] =
    useRegenerateRecoveryCodesMutation({
      fixedCacheKey: MFA_REAUTH_CACHE_KEYS.regenerate,
    });
  const [disableMfa, { isLoading: isDisabling, reset: resetDisable }] = useDisableMfaMutation({
    fixedCacheKey: MFA_REAUTH_CACHE_KEYS.disable,
  });
  const [removeTotp, { isLoading: isRemovingTotp, reset: resetRemoveTotp }] = useRemoveTotpMutation(
    {
      fixedCacheKey: MFA_REAUTH_CACHE_KEYS.removeTotp,
    }
  );
  const [acknowledge, { reset: resetAck }] = useAcknowledgeRecoveryCodesMutation({
    fixedCacheKey: MFA_REAUTH_CACHE_KEYS.acknowledge,
  });

  // Unmount-only safety net: a `fixedCacheKey` mutation is deliberately *not* cleared by RTK
  // Query's own unmount cleanup (it's meant to survive a remount), so if this component unmounts
  // without `close()` having run first, nothing else would ever clear these three cache entries.
  // `removeMutationResult` keys on `fixedCacheKey`, not `requestId`, so the closures captured on
  // mount delete the right store entries regardless of which render produced them -- the effect
  // intentionally never needs to re-run.
  React.useEffect(() => {
    return () => {
      resetRegenerate();
      resetDisable();
      resetRemoveTotp();
      resetAck();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally mount-only, see the comment above
  }, []);

  const reset = () => {
    setStep({ name: 'form' });
    stepUp.reset();
    setError(undefined);
    setDismissBlocked(false);
    setCodesSaved(false);
    resetRegenerate();
    resetDisable();
    resetRemoveTotp();
    resetAck();
  };

  const close = () => {
    reset();
    onClose();
  };

  const isSubmitting = {
    regenerate: isRegenerating,
    disable: isDisabling,
    removeTotp: isRemovingTotp,
  }[intent];

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (inFlightRef.current || !stepUp.canSubmit) {
      return;
    }
    inFlightRef.current = true;

    try {
      const reauthToken = await stepUp.requestToken();
      if (!reauthToken) {
        return;
      }

      if (intent === 'regenerate') {
        const res = await regenerateRecoveryCodes({ reauthToken });
        if ('error' in res) {
          stepUp.setError(toMessage(res.error));
          return;
        }
        setStep({ name: 'codes', recoveryCodes: res.data.recoveryCodes });
        return;
      }

      const res =
        intent === 'removeTotp'
          ? await removeTotp({ reauthToken })
          : await disableMfa({ reauthToken });
      if ('error' in res) {
        stepUp.setError(toMessage(res.error));
        return;
      }
      toggleNotification({
        type: 'success',
        message:
          intent === 'removeTotp'
            ? formatMessage({
                id: 'Settings.profile.form.section.mfa.removeTotp.success',
                defaultMessage: 'Authenticator app removed.',
              })
            : formatMessage({
                id: 'Settings.profile.form.section.mfa.disable.success',
                defaultMessage: 'Two-factor authentication disabled.',
              }),
      });
      close();
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleAcknowledged = async () => {
    setError(undefined);
    const res = await acknowledge();
    if ('error' in res) {
      setError(toMessage(res.error));
      return;
    }
    close();
  };

  const copy = COPY[intent];

  // Disabling and removing the app are the destructive ones: they read as the admin
  // `ConfirmDialog`. Regenerating goes on to a second step (the new codes), so it keeps the modal.
  if (intent !== 'regenerate') {
    return (
      <FormConfirmDialog
        open={open}
        onClose={close}
        title={formatMessage(copy.title)}
        confirmLabel={formatMessage(copy.submit)}
        canSubmit={stepUp.canSubmit}
        loading={isSubmitting || stepUp.isBusy}
        onSubmit={handleSubmit}
        fields={<StepUpFields stepUp={stepUp} />}
      >
        <Typography>{formatMessage(copy.intro)}</Typography>
      </FormConfirmDialog>
    );
  }

  return (
    <Modal.Root
      open={open}
      onOpenChange={(isOpen) => {
        if (isOpen) {
          return;
        }
        if (step.name === 'codes' && !codesSaved) {
          setDismissBlocked(true);
          return;
        }
        close();
      }}
    >
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {formatMessage(
              step.name === 'codes'
                ? {
                    id: 'Settings.profile.form.section.mfa.codes.title',
                    defaultMessage: 'Save your recovery codes',
                  }
                : copy.title
            )}
          </Modal.Title>
        </Modal.Header>

        {step.name === 'form' ? (
          <form onSubmit={handleSubmit}>
            <Modal.Body>
              <Flex direction="column" alignItems="stretch" gap={4}>
                <Typography>{formatMessage(copy.intro)}</Typography>
                <StepUpFields stepUp={stepUp} />
              </Flex>
            </Modal.Body>
            <Modal.Footer>
              <Button type="button" variant="tertiary" onClick={close}>
                {formatMessage({ id: 'app.components.Button.cancel', defaultMessage: 'Cancel' })}
              </Button>
              <Button
                type="submit"
                onClick={() => handleSubmit()}
                loading={isSubmitting || stepUp.isBusy}
                disabled={!stepUp.canSubmit}
              >
                {formatMessage(copy.submit)}
              </Button>
            </Modal.Footer>
          </form>
        ) : null}

        {step.name === 'codes' ? (
          <Modal.Body>
            <Flex direction="column" alignItems="stretch" gap={4}>
              <ErrorMessage error={error} />
              {dismissBlocked ? (
                <RecoveryCodesDismissAlert onClose={() => setDismissBlocked(false)} />
              ) : null}
              <RecoveryCodes
                codes={step.recoveryCodes}
                onAcknowledged={handleAcknowledged}
                onSavedChange={setCodesSaved}
              />
            </Flex>
          </Modal.Body>
        ) : null}
      </Modal.Content>
    </Modal.Root>
  );
};

export { ReAuthDialog };
export type { ReAuthDialogProps };
