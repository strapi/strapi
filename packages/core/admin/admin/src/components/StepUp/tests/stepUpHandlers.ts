import { http, HttpResponse } from 'msw';

import type { Me, ReauthMethod } from '../../../../../shared/contracts/mfa';

/** The code and password the step-up handler accepts. */
const STEP_UP_CODE = '123456';
const STEP_UP_PASSWORD = 'Testing123!';

interface StepUpMock {
  /** `reauthMethods` of `/mfa/me`; a second factor by default. */
  methods?: ReauthMethod[];
  /** Any other `/mfa/me` field the component under test reads. */
  status?: Partial<Me.Response['data']>;
}

interface StepUpRecord {
  /** Every body sent to `/mfa/reauth`. */
  bodies: Array<Record<string, unknown>>;
  /** Every token issued, in order: `step-up-token-1`, `step-up-token-2`, ... */
  tokens: string[];
}

/**
 * MSW handlers for `/mfa/me` and `/mfa/reauth`, for a component that steps up. The step-up accepts
 * the code `123456` (or a recovery-shaped code), the password `Testing123!`, and `recent-login`,
 * and refuses anything else the way the server does. Pass the handlers to `server.use`.
 */
const mockStepUp = ({ methods = ['totp', 'recovery'], status = {} }: StepUpMock = {}) => {
  const record: StepUpRecord = { bodies: [], tokens: [] };

  const handlers = [
    http.get('/admin/mfa/me', () =>
      HttpResponse.json({
        data: {
          enabled: !methods.includes('password') && !methods.includes('recent-login'),
          enabledAt: null,
          recoveryCodesRemaining: 8,
          codesAcknowledged: true,
          required: false,
          graceUntil: null,
          trustedDevicesEnabled: false,
          passkeysEnabled: false,
          hasLocalPassword: !methods.includes('recent-login'),
          reauthMethods: methods,
          recentLoginUntil: methods.includes('recent-login')
            ? new Date(Date.now() + 120_000).toISOString()
            : null,
          factors: { totp: { enabledAt: null }, passkeys: 0, passkeysUsable: false },
          ...status,
        },
      })
    ),
    http.post('/admin/mfa/reauth', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      record.bodies.push(body);
      const accepted =
        ((body.method === 'totp' || body.method === 'recovery') &&
          (body.code === STEP_UP_CODE || /^[A-Z0-9]{5}-?[A-Z0-9]{5}$/.test(String(body.code)))) ||
        (body.method === 'password' && body.password === STEP_UP_PASSWORD) ||
        body.method === 'recent-login';
      if (!accepted && body.method === 'password') {
        return HttpResponse.json(
          {
            error: {
              status: 400,
              name: 'ValidationError',
              message: 'Invalid credentials',
              details: {},
            },
          },
          { status: 400 }
        );
      }
      if (!accepted) {
        return HttpResponse.json(
          {
            error: {
              status: 400,
              name: 'ValidationError',
              message: 'Invalid code',
              details: { code: 'MFA_INVALID_CODE' },
            },
          },
          { status: 400 }
        );
      }
      const token = `step-up-token-${record.tokens.length + 1}`;
      record.tokens.push(token);
      return HttpResponse.json({ data: { reauthToken: token, expiresIn: 90 } });
    }),
  ];

  return { handlers, record };
};

/** A 400 with a two-factor code, as the server sends it. */
const mfaRefusal = (code: string, message = 'Refused', status = 400) =>
  HttpResponse.json(
    {
      error: {
        status,
        name: status === 403 ? 'PolicyError' : 'ValidationError',
        message,
        details: { code },
      },
    },
    { status }
  );

export { mockStepUp, mfaRefusal, STEP_UP_CODE, STEP_UP_PASSWORD };
export type { StepUpMock, StepUpRecord };
