import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { StepUpDialog } from '../StepUpDialog';

import type { ReauthMethod } from '../../../../../shared/contracts/mfa';

// jsdom has no `PublicKeyCredential`, so the passkey method is offered only through this mock
jest.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: jest.fn(() => true),
  startAuthentication: jest.fn(),
}));

const logout = jest.fn();
jest.mock('../../../features/Auth', () => ({
  ...jest.requireActual('../../../features/Auth'),
  useAuth: (_name: string, selector: (state: { logout: () => void }) => unknown) =>
    selector({ logout }),
}));

const ASSERTION = {
  id: 'credential-id',
  rawId: 'credential-id',
  response: { clientDataJSON: 'c', authenticatorData: 'a', signature: 's' },
  clientExtensionResults: {},
  type: 'public-key',
};

interface Status {
  reauthMethods: ReauthMethod[];
  enabled?: boolean;
  hasLocalPassword?: boolean;
  recentLoginUntil?: string | null;
}

/** Answers `/mfa/me` with `status`, and records every `/mfa/reauth` body. */
const setup = (status: Status, reauth?: (body: Record<string, unknown>) => Response) => {
  const bodies: Array<Record<string, unknown>> = [];
  server.use(
    http.get('/admin/mfa/me', () =>
      HttpResponse.json({
        data: {
          enabled: status.enabled ?? true,
          hasLocalPassword: status.hasLocalPassword ?? true,
          reauthMethods: status.reauthMethods,
          recentLoginUntil: status.recentLoginUntil ?? null,
        },
      })
    ),
    http.post('/admin/mfa/reauth', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return (
        reauth?.(body) ??
        HttpResponse.json({ data: { reauthToken: 'step-up-token', expiresIn: 90 } })
      );
    }),
    http.post('/admin/mfa/reauth/options', () =>
      HttpResponse.json({
        data: { challengeToken: 'challenge-token', options: { challenge: 'abc' } },
      })
    )
  );
  return bodies;
};

const refusal = (status: number, code: string, message = 'Refused') =>
  HttpResponse.json(
    { error: { status, name: 'ValidationError', message, details: { code } } },
    { status }
  );

const renderDialog = (props: Partial<React.ComponentProps<typeof StepUpDialog>> = {}) => {
  const onConfirm = jest.fn(async (_token: string): Promise<string | undefined> => undefined);
  const onClose = jest.fn();
  const utils = render(
    <StepUpDialog open onClose={onClose} action="mfa.disable" onConfirm={onConfirm} {...props} />
  );
  return { ...utils, onConfirm: (props.onConfirm as typeof onConfirm) ?? onConfirm, onClose };
};

describe('StepUpDialog', () => {
  beforeEach(() => {
    jest.mocked(browserSupportsWebAuthn).mockReturnValue(true);
    jest.mocked(startAuthentication).mockReset();
    logout.mockReset();
  });

  it('steps up with an authenticator code and hands the token to the action', async () => {
    const bodies = setup({ reauthMethods: ['totp', 'recovery'] });
    const { user, onConfirm } = renderDialog();

    const confirm = await screen.findByRole('button', { name: 'Confirm' });
    expect(confirm).toBeDisabled();
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(confirm);

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token'));
    expect(bodies).toEqual([{ action: 'mfa.disable', method: 'totp', code: '123456' }]);
  });

  it('sends a recovery code as one', async () => {
    const bodies = setup({ reauthMethods: ['totp', 'recovery'] });
    const { user, onConfirm } = renderDialog();

    await user.type(await screen.findByLabelText('Authentication code*'), 'ABCDE-12345');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({ method: 'recovery', code: 'ABCDE-12345' });
  });

  it('names the user acted on for an action on another user', async () => {
    const bodies = setup({ reauthMethods: ['totp'] });
    const { user, onConfirm } = renderDialog({ action: 'mfa.users.unlock', subjectId: 42 });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(bodies[0]).toEqual({
      action: 'mfa.users.unlock',
      subjectId: 42,
      method: 'totp',
      code: '123456',
    });
  });

  it('asks an account with no second factor for its password', async () => {
    const bodies = setup({ reauthMethods: ['password'], enabled: false });
    const { user, onConfirm } = renderDialog({ action: 'security-settings.downgrade' });

    expect(await screen.findByLabelText('Your password*')).toBeInTheDocument();
    expect(screen.queryByLabelText('Authentication code*')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token'));
    expect(bodies[0]).toEqual({
      action: 'security-settings.downgrade',
      method: 'password',
      password: 'Testing123!',
    });
  });

  it('runs the passkey ceremony when the account offers a passkey first', async () => {
    jest.mocked(startAuthentication).mockResolvedValue(ASSERTION as never);
    const bodies = setup({ reauthMethods: ['passkey', 'totp'] });
    const { user, onConfirm } = renderDialog();

    expect(
      await screen.findByText(/your device asks you to confirm with a passkey/)
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token'));
    expect(jest.mocked(startAuthentication)).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'abc' },
    });
    expect(bodies[0]).toEqual({
      action: 'mfa.disable',
      method: 'passkey',
      challengeToken: 'challenge-token',
      assertion: ASSERTION,
    });
  });

  it('lets the user switch from a passkey to a code', async () => {
    const bodies = setup({ reauthMethods: ['passkey', 'totp'] });
    const { user, onConfirm } = renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Use a code instead' }));
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({ method: 'totp' });
    expect(jest.mocked(startAuthentication)).not.toHaveBeenCalled();
  });

  it('does not offer a passkey in a browser that cannot run the ceremony', async () => {
    jest.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    setup({ reauthMethods: ['passkey', 'recovery'] });
    renderDialog();

    expect(await screen.findByLabelText('Authentication code*')).toBeInTheDocument();
    expect(screen.getByText('An unused recovery code.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use a passkey instead' })).not.toBeInTheDocument();
  });

  it('treats a dismissed passkey prompt as a cancel, with nothing sent', async () => {
    jest
      .mocked(startAuthentication)
      .mockRejectedValue(Object.assign(new Error('closed'), { name: 'NotAllowedError' }));
    const bodies = setup({ reauthMethods: ['passkey'] });
    const { user, onConfirm } = renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(jest.mocked(startAuthentication)).toHaveBeenCalled());
    expect(bodies).toHaveLength(0);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByText(/could not complete the passkey check/)).not.toBeInTheDocument();
  });

  it('reports a passkey ceremony that failed', async () => {
    jest
      .mocked(startAuthentication)
      .mockRejectedValue(Object.assign(new Error('bad'), { name: 'SecurityError' }));
    const bodies = setup({ reauthMethods: ['passkey', 'totp'] });
    const { user } = renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/could not complete the passkey check/)).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it('steps up a single sign-on account on its recent login, with nothing to type', async () => {
    const bodies = setup({
      reauthMethods: ['recent-login'],
      enabled: false,
      hasLocalPassword: false,
      recentLoginUntil: new Date(Date.now() + 120_000).toISOString(),
    });
    const { user, onConfirm } = renderDialog({ action: 'security-settings.downgrade' });

    expect(await screen.findByText(/You signed in a few minutes ago/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token'));
    expect(bodies[0]).toEqual({ action: 'security-settings.downgrade', method: 'recent-login' });
  });

  it('asks a single sign-on account whose login is too old to sign in again', async () => {
    setup({ reauthMethods: [], enabled: false, hasLocalPassword: false });
    const { user } = renderDialog();

    expect(await screen.findByText(/Sign in again, then make this change/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(logout).toHaveBeenCalled();
  });

  it('switches to signing in again when the server says the login is no longer recent', async () => {
    setup(
      {
        reauthMethods: ['recent-login'],
        enabled: false,
        hasLocalPassword: false,
        recentLoginUntil: new Date(Date.now() + 120_000).toISOString(),
      },
      () => refusal(403, 'MFA_REAUTH_STALE_LOGIN')
    );
    const { user, onConfirm } = renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('shows a wrong code in the code field and clears it for a fresh one', async () => {
    setup({ reauthMethods: ['totp', 'recovery'] }, () => refusal(400, 'MFA_INVALID_CODE'));
    const { user, onConfirm } = renderDialog();

    const field = await screen.findByLabelText('Authentication code*');
    await user.type(field, '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/That code was not accepted/)).toBeInTheDocument();
    expect(field).toHaveValue('');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('explains a method the account may not use', async () => {
    setup({ reauthMethods: ['totp'] }, () => refusal(400, 'MFA_REAUTH_METHOD_NOT_ALLOWED'));
    const { user } = renderDialog();

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText(
        'Your account cannot confirm it is you that way. Choose another method.'
      )
    ).toBeInTheDocument();
  });

  it("shows the action's refusal and asks for a new step-up on the next try", async () => {
    const bodies = setup({ reauthMethods: ['totp'] });
    const onConfirm = jest
      .fn<Promise<string | undefined>, [string]>()
      .mockResolvedValueOnce(
        'Your confirmation expired or was already used. Confirm it is you again.'
      )
      .mockResolvedValueOnce(undefined);
    const { user } = renderDialog({ onConfirm });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/Your confirmation expired/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Authentication code*'), '654321');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    expect(bodies).toHaveLength(2);
  });

  it('sends nothing when cancelled', async () => {
    const bodies = setup({ reauthMethods: ['totp'] });
    const { user, onConfirm, onClose } = renderDialog();

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    expect(bodies).toHaveLength(0);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
