import * as React from 'react';

import {
  Button,
  Field,
  Flex,
  Loader,
  TextButton,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { useAuth } from '../../features/Auth';
import { ErrorMessage } from '../ErrorMessage';

import type { StepUp } from './useStepUp';

interface StepUpFieldsProps {
  stepUp: StepUp;
}

/**
 * The fields of a step-up, inside the caller's own form: a code, a passkey prompt, the password,
 * or nothing at all, by what the account can step up with (see `useStepUp`). The caller's submit
 * button calls `stepUp.requestToken()` and is enabled by `stepUp.canSubmit`.
 *
 * It re-reads `/mfa/me` when it mounts, which is each time the caller's dialog opens, so a recovery
 * code spent elsewhere or a login that just stopped being recent is reflected.
 */
const StepUpFields = ({ stepUp }: StepUpFieldsProps) => {
  const { formatMessage } = useIntl();
  const logout = useAuth('StepUpFields', (state) => state.logout);
  const fieldRef = React.useRef<HTMLInputElement>(null);
  const { mode, error, refresh } = stepUp;

  React.useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, []);

  // The field the user retypes takes focus each time a new refusal arrives
  React.useEffect(() => {
    if (error) {
      fieldRef.current?.focus();
    }
  }, [error]);

  const switchTo = (next: 'code' | 'passkey') =>
    stepUp.switchableModes.includes(next) && stepUp.mode !== next ? (
      <Flex>
        <TextButton type="button" onClick={() => stepUp.setMode(next)}>
          {next === 'passkey'
            ? formatMessage({
                id: 'Settings.mfa.stepUp.usePasskey',
                defaultMessage: 'Use a passkey instead',
              })
            : formatMessage({
                id: 'Settings.mfa.stepUp.useCode',
                defaultMessage: 'Use a code instead',
              })}
        </TextButton>
      </Flex>
    ) : null;

  if (mode === 'loading') {
    return (
      <Flex justifyContent="center">
        <Loader small>
          {formatMessage({ id: 'Settings.mfa.stepUp.loading', defaultMessage: 'Loading' })}
        </Loader>
      </Flex>
    );
  }

  if (mode === 'code') {
    let hint;
    if (stepUp.acceptsTotp && stepUp.acceptsRecovery) {
      hint = formatMessage({
        id: 'Settings.mfa.stepUp.code.hint',
        defaultMessage: 'A code from your authenticator app, or an unused recovery code.',
      });
    } else if (stepUp.acceptsTotp) {
      hint = formatMessage({
        id: 'Settings.mfa.stepUp.code.hint.totp',
        defaultMessage: 'A code from your authenticator app.',
      });
    } else {
      hint = formatMessage({
        id: 'Settings.mfa.stepUp.code.hint.recovery',
        defaultMessage: 'An unused recovery code.',
      });
    }

    return (
      <Flex direction="column" alignItems="stretch" gap={2}>
        <Field.Root name="stepUpCode" required hint={hint} error={error}>
          <Field.Label>
            {formatMessage({
              id: 'Auth.form.mfa.code.label',
              defaultMessage: 'Authentication code',
            })}
          </Field.Label>
          <TextInput
            ref={fieldRef}
            autoComplete="one-time-code"
            maxLength={32}
            value={stepUp.code}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => stepUp.setCode(e.target.value)}
          />
          <Field.Hint />
          <Field.Error />
        </Field.Root>
        {switchTo('passkey')}
      </Flex>
    );
  }

  if (mode === 'password') {
    return (
      <Field.Root name="stepUpPassword" required error={error}>
        <Field.Label>
          {formatMessage({
            id: 'Settings.mfa.stepUp.password.label',
            defaultMessage: 'Your password',
          })}
        </Field.Label>
        <TextInput
          ref={fieldRef}
          type="password"
          autoComplete="current-password"
          value={stepUp.password}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => stepUp.setPassword(e.target.value)}
        />
        <Field.Error />
      </Field.Root>
    );
  }

  if (mode === 'passkey') {
    return (
      <Flex direction="column" alignItems="stretch" gap={2}>
        <Typography>
          {formatMessage({
            id: 'Settings.mfa.stepUp.passkey.description',
            defaultMessage: 'When you continue, your device asks you to confirm with a passkey.',
          })}
        </Typography>
        <ErrorMessage error={error} />
        {switchTo('code')}
      </Flex>
    );
  }

  if (mode === 'recent-login') {
    return (
      <Flex direction="column" alignItems="stretch" gap={2}>
        <Typography>
          {formatMessage({
            id: 'Settings.mfa.stepUp.recentLogin',
            defaultMessage: 'You signed in a few minutes ago, so nothing more is needed.',
          })}
        </Typography>
        <ErrorMessage error={error} />
      </Flex>
    );
  }

  if (mode === 'sign-in-again') {
    return (
      <Flex direction="column" alignItems="stretch" gap={2}>
        <Typography>
          {formatMessage({
            id: 'Settings.mfa.stepUp.signInAgain.description',
            defaultMessage:
              'You sign in through single sign-on, which confirms it is you for 5 minutes after you sign in. Sign in again, then make this change.',
          })}
        </Typography>
        <Flex>
          <Button type="button" variant="secondary" onClick={() => logout()}>
            {formatMessage({
              id: 'Settings.mfa.stepUp.signInAgain.button',
              defaultMessage: 'Sign in again',
            })}
          </Button>
        </Flex>
      </Flex>
    );
  }

  return (
    <Typography>
      {formatMessage({
        id: 'Settings.mfa.stepUp.unavailable',
        defaultMessage:
          'None of your two-factor methods can be used here. Ask an administrator to reset your two-factor authentication.',
      })}
    </Typography>
  );
};

export { StepUpFields };
export type { StepUpFieldsProps };
