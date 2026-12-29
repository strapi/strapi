import * as React from 'react';

import { startAuthentication, type AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { useIntl } from 'react-intl';

import {
  SUBJECT_STEP_UP_ACTIONS,
  type Reauth,
  type ReauthMethod,
  type StepUpAction,
} from '../../../../shared/contracts/mfa';
import { MFA_ERROR_CODES } from '../../../../shared/utils/mfa-error-codes';
import { useMfaErrorMessage } from '../../hooks/useMfaErrorMessage';
import {
  useGetMfaStatusQuery,
  useReauthMutation,
  useReauthOptionsMutation,
} from '../../services/mfa';
import { isBaseQueryError } from '../../utils/baseQuery';
import { ceremonyErrorKind, passkeyAvailability } from '../../utils/webauthn';

import type { Data } from '@strapi/types';

/**
 * What the step-up asks for right now.
 *
 * - `code`: a code from the authenticator app or an unused recovery code, in one field.
 * - `passkey`: the browser's passkey prompt.
 * - `password`: the password of an account with no second factor.
 * - `recent-login`: nothing to type; an account with neither a factor nor a password, signed in
 *   less than five minutes ago.
 * - `sign-in-again`: the same account once its login is older than that.
 * - `unavailable`: an account with a factor but no way to use any of them here.
 */
type StepUpMode =
  'loading' | 'code' | 'passkey' | 'password' | 'recent-login' | 'sign-in-again' | 'unavailable';

interface StepUpOptions {
  /** The user the action acts on, for the actions in `SUBJECT_STEP_UP_ACTIONS`. */
  subjectId?: Data.ID;
  /** `false` when the request does not need a step-up (two-factor authentication is off, or the
   * account is exempt): no query is made and `requestToken` must not be called. */
  enabled?: boolean;
}

interface StepUp {
  action: StepUpAction;
  enabled: boolean;
  mode: StepUpMode;
  /** The modes the user may switch between, `code` and `passkey` at most. */
  switchableModes: Array<'code' | 'passkey'>;
  setMode: (mode: 'code' | 'passkey') => void;
  /** Which kinds of code the code field takes, for its hint. */
  acceptsTotp: boolean;
  acceptsRecovery: boolean;
  code: string;
  setCode: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  /** A refusal to show in the step-up's own slot, from the step-up or from the caller's request. */
  error?: string;
  setError: (message?: string) => void;
  /** Whether what the mode asks for is filled in. */
  canSubmit: boolean;
  isBusy: boolean;
  /**
   * Proves it is the user and resolves with a single-use step-up token for `action`, or with
   * `null` when that failed or was cancelled (the reason is in `error`). Call it right before the
   * request the token authorises and send the token there: it lives 90 seconds and is spent once.
   */
  requestToken: () => Promise<string | null>;
  /** Re-reads what the account can step up with. `StepUpFields` calls it when it mounts. */
  refresh: () => void;
  /** Clears what was typed, the error and the chosen mode, for when the caller's dialog closes. */
  reset: () => void;
}

const MIN_CODE_LENGTH = 6;

/** An authenticator code is six digits; anything else typed in the field is a recovery code. */
const isTotpShaped = (code: string) => /^\d{6}$/.test(code.replace(/\s/g, ''));

/**
 * The step-up for one sensitive action: the state behind `StepUpFields` and the request that turns
 * what the user typed (or their passkey) into a token from `POST /mfa/reauth`.
 *
 * It offers only what `/mfa/me` reports in `reauthMethods` for this user: an enrolled account steps
 * up with a second factor, one with no factor with its password, and one with neither with its
 * recent login. A passkey is offered only when this browser can run the ceremony.
 *
 * The token is never kept here: `requestToken` resolves it to the caller and resets the mutation,
 * so it does not stay in the store either.
 */
const useStepUp = (
  action: StepUpAction,
  { subjectId, enabled = true }: StepUpOptions = {}
): StepUp => {
  const { formatMessage } = useIntl();
  const toMessage = useMfaErrorMessage();
  const {
    data: status,
    isLoading,
    refetch,
  } = useGetMfaStatusQuery(undefined, {
    skip: !enabled,
  });
  const [reauth] = useReauthMutation();
  const [reauthOptions] = useReauthOptionsMutation();

  const [chosenMode, setChosenMode] = React.useState<'code' | 'passkey'>();
  const [code, setCode] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string>();
  const [stale, setStale] = React.useState(false);
  const [isBusy, setIsBusy] = React.useState(false);
  const inFlightRef = React.useRef(false);

  const methods: ReauthMethod[] = (status?.reauthMethods ?? []).filter(
    (method) => method !== 'passkey' || passkeyAvailability() === 'available'
  );
  const acceptsTotp = methods.includes('totp');
  const acceptsRecovery = methods.includes('recovery');
  const switchableModes: Array<'code' | 'passkey'> = [];
  methods.forEach((method) => {
    let mode: 'code' | 'passkey' | null = null;
    if (method === 'passkey') {
      mode = 'passkey';
    } else if (method === 'totp' || method === 'recovery') {
      mode = 'code';
    }
    if (mode && !switchableModes.includes(mode)) {
      switchableModes.push(mode);
    }
  });

  const recentLoginExpired =
    status?.recentLoginUntil !== null &&
    status?.recentLoginUntil !== undefined &&
    new Date(status.recentLoginUntil).getTime() <= Date.now();

  let mode: StepUpMode;
  if (!status || isLoading) {
    mode = 'loading';
  } else if (switchableModes.length > 0) {
    mode = chosenMode && switchableModes.includes(chosenMode) ? chosenMode : switchableModes[0];
  } else if (methods.includes('password')) {
    mode = 'password';
  } else if (methods.includes('recent-login') && !stale && !recentLoginExpired) {
    mode = 'recent-login';
  } else if (!status.enabled && !status.hasLocalPassword) {
    mode = 'sign-in-again';
  } else {
    mode = 'unavailable';
  }

  const trimmedCode = code.trim();
  const canSubmit =
    !isBusy &&
    ((mode === 'code' && trimmedCode.length >= MIN_CODE_LENGTH) ||
      (mode === 'password' && password.length > 0) ||
      mode === 'passkey' ||
      mode === 'recent-login');

  const takesSubject = SUBJECT_STEP_UP_ACTIONS.includes(action);
  const target = takesSubject && subjectId !== undefined ? { subjectId } : {};

  /** Runs the passkey ceremony and returns the body to send, or `null` after showing why not. */
  const passkeyBody = async (): Promise<Reauth.Request['body'] | null> => {
    const optionsRequest = reauthOptions();
    const optionsRes = await optionsRequest;
    // The challenge is single-use; it need not stay in the store
    optionsRequest.reset();
    if ('error' in optionsRes) {
      setError(toMessage(optionsRes.error));
      return null;
    }

    let assertion: AuthenticationResponseJSON;
    try {
      assertion = await startAuthentication({ optionsJSON: optionsRes.data.options });
    } catch (ceremonyError) {
      // A dismissed prompt is the user's own choice: nothing to report
      if (ceremonyErrorKind(ceremonyError) !== 'dismissed') {
        setError(
          formatMessage({
            id: 'Settings.mfa.stepUp.passkey.failed',
            defaultMessage:
              'Your device could not complete the passkey check. Try again, or use another method.',
          })
        );
      }
      return null;
    }

    return {
      action,
      ...target,
      method: 'passkey',
      challengeToken: optionsRes.data.challengeToken,
      assertion,
    };
  };

  const requestToken = async (): Promise<string | null> => {
    if (!enabled || inFlightRef.current || !canSubmit) {
      return null;
    }
    inFlightRef.current = true;
    setIsBusy(true);
    setError(undefined);

    try {
      let body: Reauth.Request['body'] | null = null;
      switch (mode) {
        case 'code':
          // The server checks a `totp` code against the app only, so the shape picks the method
          body = {
            action,
            ...target,
            method:
              acceptsTotp && (isTotpShaped(trimmedCode) || !acceptsRecovery) ? 'totp' : 'recovery',
            code: trimmedCode,
          };
          break;
        case 'password':
          body = { action, ...target, method: 'password', password };
          break;
        case 'recent-login':
          body = { action, ...target, method: 'recent-login' };
          break;
        case 'passkey':
          body = await passkeyBody();
          break;
        default:
          body = null;
      }
      if (!body) {
        return null;
      }

      const request = reauth(body);
      const res = await request;
      // The token must not stay in the store
      request.reset();
      if ('error' in res) {
        const errorCode = isBaseQueryError(res.error)
          ? (res.error as { details?: { code?: unknown } }).details?.code
          : undefined;
        if (errorCode === MFA_ERROR_CODES.REAUTH_STALE_LOGIN) {
          setStale(true);
        }
        if (
          errorCode === MFA_ERROR_CODES.REAUTH_STALE_LOGIN ||
          errorCode === MFA_ERROR_CODES.REAUTH_METHOD_NOT_ALLOWED
        ) {
          refetch();
        }
        // A code is spent or wrong either way; the user types a fresh one
        setCode('');
        setError(toMessage(res.error));
        return null;
      }

      setCode('');
      setPassword('');
      return res.data.reauthToken;
    } finally {
      inFlightRef.current = false;
      setIsBusy(false);
    }
  };

  const setMode = (next: 'code' | 'passkey') => {
    setChosenMode(next);
    setError(undefined);
  };

  const refresh = () => {
    if (enabled) {
      refetch();
    }
  };

  const reset = () => {
    setChosenMode(undefined);
    setCode('');
    setPassword('');
    setError(undefined);
    setStale(false);
  };

  return {
    action,
    enabled,
    mode,
    switchableModes,
    setMode,
    acceptsTotp,
    acceptsRecovery,
    code,
    setCode,
    password,
    setPassword,
    error,
    setError,
    canSubmit,
    isBusy,
    requestToken,
    refresh,
    reset,
  };
};

export { useStepUp };
export type { StepUp, StepUpMode, StepUpOptions };
