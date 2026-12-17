import * as React from 'react';

import { startAuthentication, type AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { Box, Button, Checkbox, Flex, Main, Typography, Link } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import { Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import * as yup from 'yup';

import { Form, type FormHelpers, useForm } from '../../../components/Form';
import { InputRenderer } from '../../../components/FormInputs/Renderer';
import { Logo } from '../../../components/UnauthenticatedLogo';
import { useMfaLogin } from '../../../features/Auth';
import { useMfaErrorMessage } from '../../../hooks/useMfaErrorMessage';
import {
  UnauthenticatedLayout,
  Column,
  LayoutContent,
} from '../../../layouts/UnauthenticatedLayout';
import { useLoginMfaWebauthnOptionsMutation } from '../../../services/auth';
import { translatedErrors } from '../../../utils/translatedErrors';
import { ceremonyErrorKind, passkeyAvailability } from '../../../utils/webauthn';
import { getRedirectTo } from '../utils';

import type { MfaChallengeFactors } from '../../../../../shared/contracts/authentication';

/** `createBrowserRouter` persists router state in `window.history.state.usr` and restores it on a
 * full reload, so the history-clearing effect below is what makes a refresh return to login. */
export interface MfaChallengeLocationState {
  challengeToken: string;
  expiresIn: number;
  rememberMe: boolean;
  /** Optional only because an older bundle's state may be in flight; read as null. */
  trustedDeviceDays?: number | null;
  /** Optional for the same reason; read as an authenticator app and recovery codes, and the code
   * field always works. */
  factors?: MfaChallengeFactors;
}

/** What an absent `factors` reads as: the code field, as before passkeys could stand alone. */
const DEFAULT_FACTORS: MfaChallengeFactors = { totp: true, passkey: false, recoveryCode: true };

const isFactors = (value: unknown): value is MfaChallengeFactors =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as MfaChallengeFactors).totp === 'boolean' &&
  typeof (value as MfaChallengeFactors).passkey === 'boolean' &&
  typeof (value as MfaChallengeFactors).recoveryCode === 'boolean';

const isChallengeState = (value: unknown): value is MfaChallengeLocationState =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as MfaChallengeLocationState).challengeToken === 'string' &&
  typeof (value as MfaChallengeLocationState).expiresIn === 'number' &&
  typeof (value as MfaChallengeLocationState).rememberMe === 'boolean' &&
  (typeof (value as MfaChallengeLocationState).trustedDeviceDays === 'number' ||
    (value as MfaChallengeLocationState).trustedDeviceDays === null ||
    (value as MfaChallengeLocationState).trustedDeviceDays === undefined) &&
  (isFactors((value as MfaChallengeLocationState).factors) ||
    (value as MfaChallengeLocationState).factors === undefined);

// The server's bounds. Which factor it is gets decided server-side.
const MFA_SCHEMA = yup.object().shape({
  code: yup
    .string()
    .required(translatedErrors.required)
    // These descriptors interpolate a `{min}`/`{max}`, so passing one bare makes `formatMessage`
    // throw and crash the form.
    .min(6, { ...translatedErrors.minLength, values: { min: 6 } })
    .max(32, { ...translatedErrors.maxLength, values: { max: 32 } }),
});

type CodeErrorSetter = FormHelpers<{ code: string }>['setErrors'];

/**
 * Inside the `<Form>` only to reach its `setErrors`: the passkey path is a click, not a submit, and
 * its refusal belongs in the same place as a refused code -- under the code field.
 */
const PasskeyButton = ({
  onClick,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick'> & {
  onClick: (setErrors: CodeErrorSetter) => void;
}) => {
  const setErrors = useForm('PasskeyButton', (state) => state.setErrors);
  return <Button {...props} onClick={() => onClick(setErrors)} />;
};

const MfaChallenge = () => {
  const toMessage = useMfaErrorMessage();
  const { formatMessage } = useIntl();
  const location = useLocation();
  const navigate = useNavigate();
  const { loginMfa, loginMfaWebauthn } = useMfaLogin('MfaChallenge', (auth) => auth);
  const [webauthnOptions] = useLoginMfaWebauthnOptionsMutation();

  // Captured once on mount, because the effect below clears `location.state` right after: reading
  // it again would bounce the user to login immediately after the challenge validated.
  const [challenge] = React.useState<MfaChallengeLocationState | null>(() =>
    isChallengeState(location.state) ? location.state : null
  );

  const trustedDeviceDays = challenge?.trustedDeviceDays ?? null;

  /**
   * `trustDevice` lives here rather than in the `<Form>`'s own values because the passkey path is
   * a button click, not a form submit, and so never sees them. Leaving the flag in form state
   * silently drops "Trust this device" for every passkey login.
   */
  const [trustDevice, setTrustDevice] = React.useState(false);
  const [passkeyBusy, setPasskeyBusy] = React.useState(false);
  /**
   * Lifted the same way `trustDevice` was, so both submit paths can read the other's busy
   * flag. Without it, `Verify` and `Use a passkey` could both be in flight at
   * once, racing the same single-use challenge -- whichever loses shows the same generic refusal
   * as a genuine failure, and the verify route charges an attempt against the challenge's budget
   * even for a self-inflicted race.
   */
  const [codeBusy, setCodeBusy] = React.useState(false);
  /**
   * The synchronous re-entrancy guard both submit paths share, for the reason `ReAuthDialog`
   * gives: a fast double Enter fires `onSubmit` twice before React re-renders with the busy
   * state set, so a state-based check is stale for the second call. The `codeBusy`/`passkeyBusy`
   * state above still drives the buttons' `loading`/`disabled`; this decides whether the work
   * actually runs.
   *
   * It matters more here than in a dialog: the challenge is single use, and the verify route
   * charges an attempt against its budget before evaluating anything. A self-inflicted race
   * therefore costs the user one of their attempts and shows the loser's generic refusal over a
   * login that in fact succeeded.
   */
  const inFlightRef = React.useRef(false);

  const hasClearedHistoryStateRef = React.useRef(false);

  React.useEffect(() => {
    if (!challenge || hasClearedHistoryStateRef.current) {
      return;
    }
    hasClearedHistoryStateRef.current = true;

    // Without this, `window.history.state.usr` still carries the challenge token after a refresh, a
    // revisit from history, or a back/forward navigation.
    navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state: null }
    );
  }, [challenge, location.pathname, location.search, navigate]);

  /**
   * The server refuses a lapsed challenge with the same message as a wrong code, which sends the
   * user hunting for a typo when the only way forward is to sign in again. `expiresIn` is in
   * seconds, from when the challenge was issued -- close enough to mount for this purpose.
   */
  const [expired, setExpired] = React.useState(false);
  React.useEffect(() => {
    if (!challenge) {
      return undefined;
    }
    const timer = window.setTimeout(() => setExpired(true), challenge.expiresIn * 1000);
    return () => window.clearTimeout(timer);
  }, [challenge]);

  if (!challenge) {
    return <Navigate to={{ pathname: '/auth/login', search: location.search }} replace />;
  }

  /** A refusal reads under the code field, in the field's own error slot, like a validation
   * error -- not above the form, where it read as a page-level fault. */
  const handleSubmit = async (
    { code }: { code: string },
    { setErrors }: Pick<FormHelpers<{ code: string }>, 'setErrors'>
  ) => {
    // Enter can submit before React re-renders the disabled attribute, and two concurrent calls race
    // the same single-use challenge: the loser shows a refusal over a login that succeeded, and the
    // verify route charges an attempt for a race the user did not cause.
    if (inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;
    setErrors({});
    setCodeBusy(true);

    try {
      const res = await loginMfa({
        challengeToken: challenge.challengeToken,
        code,
        rememberMe: challenge.rememberMe,
        trustDevice: trustedDeviceDays !== null && trustDevice,
      });

      if ('error' in res) {
        setErrors({ code: toMessage(res.error) });
        return;
      }

      navigate(getRedirectTo(location.search));
    } finally {
      inFlightRef.current = false;
      setCodeBusy(false);
    }
  };

  /** Called per render rather than hoisted: module scope would freeze the answer for the life of
   * the bundle, and defeat the per-test mock. */
  const factors = challenge.factors ?? DEFAULT_FACTORS;
  const availability = factors.passkey ? passkeyAvailability() : null;
  const showPasskey = availability === 'available';

  /** Three steps that must stay in this order: options (which stores the ceremony's challenge on
   * the challenge row), the browser ceremony, then the assertion. */
  const handlePasskey = async (setErrors: CodeErrorSetter) => {
    // The same ref `handleSubmit` uses: the two paths spend one challenge between them.
    if (inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;
    setErrors({});
    setPasskeyBusy(true);

    try {
      const optionsRes = await webauthnOptions({ challengeToken: challenge.challengeToken });
      if ('error' in optionsRes) {
        setErrors({ code: toMessage(optionsRes.error) });
        return;
      }

      let assertion: AuthenticationResponseJSON;
      try {
        assertion = await startAuthentication({ optionsJSON: optionsRes.data });
      } catch (error) {
        // A dismissed prompt is a no-op: the user closed their own dialog. Everything else gets one
        // neutral line, because the cause is not safe to paraphrase.
        if (ceremonyErrorKind(error) !== 'dismissed') {
          setErrors({
            code: formatMessage({
              id: 'Auth.form.mfa.passkey.failed',
              defaultMessage:
                'Your device could not complete the passkey check. Try again, or enter a code instead.',
            }),
          });
        }
        return;
      }

      const res = await loginMfaWebauthn({
        challengeToken: challenge.challengeToken,
        assertion,
        rememberMe: challenge.rememberMe,
        trustDevice: trustedDeviceDays !== null && trustDevice,
      });

      if ('error' in res) {
        setErrors({ code: toMessage(res.error) });
        return;
      }

      navigate(getRedirectTo(location.search));
    } finally {
      inFlightRef.current = false;
      setPasskeyBusy(false);
    }
  };

  return (
    <UnauthenticatedLayout>
      <Main>
        <LayoutContent>
          <Column>
            <Logo />
            <Box paddingTop={6} paddingBottom={1}>
              <Typography variant="alpha" tag="h1" textAlign="center">
                {formatMessage({
                  id: 'Auth.form.mfa.title',
                  defaultMessage: 'Two-factor authentication',
                })}
              </Typography>
            </Box>
            <Box paddingBottom={7}>
              <Typography
                variant="epsilon"
                textColor="neutral600"
                textAlign="center"
                display="block"
              >
                {/* An account whose only factor is a passkey has no app to read a code from: the
                    field takes a recovery code, and says so. */}
                {factors.totp
                  ? formatMessage({
                      id: 'Auth.form.mfa.subtitle',
                      defaultMessage:
                        'Enter the code from your authenticator app, or one of your recovery codes.',
                    })
                  : factors.passkey
                    ? formatMessage({
                        id: 'Auth.form.mfa.subtitle.passkey',
                        defaultMessage: 'Use your passkey, or enter one of your recovery codes.',
                      })
                    : formatMessage({
                        id: 'Auth.form.mfa.subtitle.recoveryOnly',
                        defaultMessage:
                          'Your passkeys cannot be used to log in right now. Enter one of your recovery codes.',
                      })}
              </Typography>
            </Box>
            {expired ? (
              <Typography id="global-form-error" role="alert" tabIndex={-1} textColor="danger600">
                {formatMessage({
                  id: 'Auth.form.mfa.expired',
                  defaultMessage:
                    'This login attempt has expired. Go back to login and log in again.',
                })}
              </Typography>
            ) : null}
          </Column>
          <Form
            method="POST"
            initialValues={{ code: '' }}
            onSubmit={handleSubmit}
            validationSchema={MFA_SCHEMA}
          >
            <Flex direction="column" alignItems="stretch" gap={6}>
              <InputRenderer
                label={
                  factors.totp
                    ? formatMessage({
                        id: 'Auth.form.mfa.code.label',
                        defaultMessage: 'Authentication code',
                      })
                    : formatMessage({
                        id: 'Auth.form.mfa.code.label.recovery',
                        defaultMessage: 'Recovery code',
                      })
                }
                name="code"
                required
                type="string"
                autoComplete="one-time-code"
                maxLength={32}
              />
              {trustedDeviceDays !== null ? (
                <Checkbox
                  name="trustDevice"
                  checked={trustDevice}
                  onCheckedChange={(checked) => setTrustDevice(checked === true)}
                >
                  {formatMessage(
                    {
                      id: 'Auth.form.mfa.trustDevice.label',
                      defaultMessage:
                        'Trust this device for {days, plural, one {# day} other {# days}}',
                    },
                    { days: trustedDeviceDays }
                  )}
                </Checkbox>
              ) : null}
              <Button fullWidth type="submit" loading={codeBusy} disabled={passkeyBusy || expired}>
                {formatMessage({ id: 'Auth.form.mfa.button.verify', defaultMessage: 'Verify' })}
              </Button>
              {showPasskey ? (
                <PasskeyButton
                  fullWidth
                  type="button"
                  variant="tertiary"
                  onClick={handlePasskey}
                  loading={passkeyBusy}
                  disabled={codeBusy || expired}
                >
                  {formatMessage({
                    id: 'Auth.form.mfa.passkey.button',
                    defaultMessage: 'Use a passkey',
                  })}
                </PasskeyButton>
              ) : availability === 'insecure-context' ? (
                // The far likelier cause on a self-hosted panel than an incapable browser. Saying
                // nothing made the passkey button simply vanish at login with no explanation.
                <Typography variant="pi" textColor="neutral600" textAlign="center">
                  {formatMessage({
                    id: 'Settings.profile.form.section.mfa.passkeys.insecure',
                    defaultMessage:
                      'Passkeys need the admin panel to be served over HTTPS. This page is not, so your device will not offer them.',
                  })}
                </Typography>
              ) : null}
            </Flex>
          </Form>
        </LayoutContent>
        <Flex direction="column" alignItems="center" gap={3} paddingTop={4}>
          <Link isExternal={false} tag={NavLink} to="/auth/login">
            {formatMessage({ id: 'Auth.form.mfa.link.back', defaultMessage: 'Back to login' })}
          </Link>
          {/* The defining failure of two-factor authentication, on the screen where it happens. There
              is no self-service way out, and saying so plainly beats implying one. */}
          <Typography variant="pi" textColor="neutral600" textAlign="center">
            {formatMessage({
              id: 'Auth.form.mfa.lost',
              defaultMessage:
                'Lost your authenticator and your recovery codes? An administrator can reset two-factor authentication for your account.',
            })}
          </Typography>
        </Flex>
      </Main>
    </UnauthenticatedLayout>
  );
};

export { MfaChallenge };
