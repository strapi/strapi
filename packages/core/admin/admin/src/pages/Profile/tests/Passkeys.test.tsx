import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { MAX_PASSKEYS_PER_USER, type Passkey } from '../../../../../shared/contracts/mfa';
import { mfaRefusal, mockStepUp } from '../../../components/StepUp/tests/stepUpHandlers';
import { Passkeys } from '../Passkeys';

// Hoisted above every import by `babel-plugin-jest-hoist`, despite sitting below them: jsdom
// defines no `window.PublicKeyCredential`, so the real `browserSupportsWebAuthn()` returns false
// and neither the Add button nor a ceremony would ever be reachable.
jest.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: jest.fn(() => true),
  startRegistration: jest.fn(),
  startAuthentication: jest.fn(),
}));

const PASSKEYS: Passkey[] = [
  {
    id: '3',
    name: 'MacBook Touch ID',
    createdAt: '2026-09-01T10:14:00.000Z',
    lastUsedAt: '2026-09-08T09:00:00.000Z',
  },
  {
    id: '4',
    name: 'YubiKey 5C',
    createdAt: '2026-09-02T08:00:00.000Z',
    lastUsedAt: null,
  },
];

const OPTIONS = { challenge: 'Y2hhbGxlbmdl', rp: { id: 'localhost', name: 'Strapi' } };
const REGISTRATION = {
  id: 'credential-id',
  rawId: 'credential-id',
  type: 'public-key',
  clientExtensionResults: {},
  response: { attestationObject: 'YXR0', clientDataJSON: 'Y2xpZW50' },
};

const list = (passkeys: Passkey[]) =>
  http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: passkeys }));

describe('Passkeys', () => {
  let stepUp: ReturnType<typeof mockStepUp>['record'];

  beforeEach(() => {
    jest.mocked(browserSupportsWebAuthn).mockReturnValue(true);
    jest.mocked(startRegistration).mockReset();
    // An account with an authenticator app: it steps up with a code
    const mock = mockStepUp({ methods: ['totp', 'recovery'] });
    stepUp = mock.record;
    server.use(...mock.handlers);
  });

  // `browserSupportsWebAuthn()` is only `PublicKeyCredential !== undefined`, and browsers do not
  // expose it outside a secure context. A self-hosted panel on plain http therefore fails it in
  // a perfectly capable Chrome, and "this browser does not support passkeys" sends the operator
  // to look at the wrong thing entirely.
  it('blames the insecure origin, not the browser, when the page is not served over HTTPS', async () => {
    jest.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    const secure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });

    try {
      server.use(list(PASSKEYS));
      render(<Passkeys />);

      expect(await screen.findByText(/served over HTTPS/i)).toBeInTheDocument();
      expect(screen.queryByText(/does not support passkeys/i)).not.toBeInTheDocument();
    } finally {
      if (secure) Object.defineProperty(window, 'isSecureContext', secure);
    }
  });

  it('blames the browser when the context is secure but WebAuthn is missing', async () => {
    jest.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    const secure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });

    try {
      server.use(list(PASSKEYS));
      render(<Passkeys />);

      expect(await screen.findByText(/does not support passkeys/i)).toBeInTheDocument();
      expect(screen.queryByText(/served over HTTPS/i)).not.toBeInTheDocument();
    } finally {
      if (secure) Object.defineProperty(window, 'isSecureContext', secure);
    }
  });

  it('lists passkeys with their name, added date and last use', async () => {
    server.use(list(PASSKEYS));
    render(<Passkeys />);

    expect(await screen.findByRole('heading', { name: 'Passkeys' })).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(screen.getByText('MacBook Touch ID')).toBeInTheDocument();
    expect(screen.getByText('YubiKey 5C')).toBeInTheDocument();
    expect(screen.getByText('Not yet')).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent(/2026/);
    expect(screen.getAllByRole('button', { name: /^Remove .+/ })).toHaveLength(2);
    // Each row's button names its passkey, so a screen reader can tell them apart.
    expect(screen.getByRole('button', { name: 'Remove YubiKey 5C' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeInTheDocument();
  });

  it('shows the empty state without a table', async () => {
    server.use(list([]));
    render(<Passkeys />);

    expect(
      await screen.findByText('No passkeys. Add one to log in with your device instead of a code.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    // Adding one is still the point of the empty state
    expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeInTheDocument();
  });

  it('replaces the Add button with a note in a browser without WebAuthn', async () => {
    jest.mocked(browserSupportsWebAuthn).mockReturnValue(false);
    // Pinned secure, so this stays a test about the browser rather than the origin.
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    server.use(list(PASSKEYS));
    render(<Passkeys />);

    expect(await screen.findByRole('heading', { name: 'Passkeys' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a passkey' })).not.toBeInTheDocument();
    expect(screen.getByText('This device does not support passkeys.')).toBeInTheDocument();
    // Existing rows are still listed and still removable from here
    expect(screen.getByText('MacBook Touch ID')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Remove .+/ })).toHaveLength(2);
  });

  // Adding one starts with a step-up, which spends a code before the server checks the per-user
  // cap, so offering a button that can only be refused burns a code on a guaranteed rejection.
  it('replaces the Add button with a note at the passkey cap, without spending a factor attempt', async () => {
    const atCap: Passkey[] = Array.from({ length: MAX_PASSKEYS_PER_USER }, (_, index) => ({
      id: String(index),
      name: `Key ${index}`,
      createdAt: '2026-09-01T10:14:00.000Z',
      lastUsedAt: null,
    }));
    server.use(list(atCap));
    render(<Passkeys />);

    expect(await screen.findByRole('heading', { name: 'Passkeys' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a passkey' })).not.toBeInTheDocument();
    expect(
      screen.getByText('You have reached the limit of 10 passkeys. Remove one to add another.')
    ).toBeInTheDocument();
    // Existing rows are still listed and still removable from here
    expect(screen.getAllByRole('button', { name: /^Remove .+/ })).toHaveLength(
      MAX_PASSKEYS_PER_USER
    );
  });

  it('offers the Add button again one below the cap', async () => {
    const belowCap: Passkey[] = Array.from({ length: MAX_PASSKEYS_PER_USER - 1 }, (_, index) => ({
      id: String(index),
      name: `Key ${index}`,
      createdAt: '2026-09-01T10:14:00.000Z',
      lastUsedAt: null,
    }));
    server.use(list(belowCap));
    render(<Passkeys />);

    expect(await screen.findByRole('button', { name: 'Add a passkey' })).toBeInTheDocument();
    expect(screen.queryByText(/reached the limit of 10 passkeys/)).not.toBeInTheDocument();
  });

  /** Fills the removal dialog's step-up and submits it. */
  const confirmRemoval = async (user: ReturnType<typeof render>['user']) => {
    await user.click(screen.getAllByRole('button', { name: /^Remove .+/ })[0]);
    await screen.findByRole('alertdialog', { name: 'Remove this passkey?' });
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  };

  it('removes one passkey after re-authentication, toasts, and the list refreshes', async () => {
    let passkeys = PASSKEYS;
    let body: Record<string, unknown> | undefined;
    let header: string | null = null;
    server.use(
      http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: passkeys })),
      http.post('/admin/mfa/passkeys/remove', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        header = request.headers.get('X-Strapi-Reauth');
        passkeys = passkeys.filter((passkey) => passkey.id !== '3');
        return new HttpResponse(null, { status: 204 });
      })
    );
    const { user } = render(<Passkeys />);
    await screen.findByText('MacBook Touch ID');

    await confirmRemoval(user);

    expect(await screen.findByText('Passkey removed.')).toBeInTheDocument();
    // Removing a credential costs what adding one does: a step-up for this action, spent on it.
    expect(stepUp.bodies).toEqual([
      { action: 'mfa.passkeys.remove', method: 'totp', code: '123456' },
    ]);
    expect(header).toBe('step-up-token-1');
    expect(body).toEqual({ id: '3' });
    await waitFor(() => expect(screen.queryByText('MacBook Touch ID')).not.toBeInTheDocument());
    expect(screen.getByText('YubiKey 5C')).toBeInTheDocument();
  });

  const meWith = (factors: { totp: object | null; passkeys: number; passkeysUsable: boolean }) =>
    http.get('/admin/mfa/me', () =>
      HttpResponse.json({
        data: {
          enabled: true,
          enabledAt: '2026-09-01T10:14:00.000Z',
          recoveryCodesRemaining: 10,
          codesAcknowledged: true,
          required: false,
          graceUntil: null,
          trustedDevicesEnabled: false,
          passkeysEnabled: true,
          hasLocalPassword: true,
          reauthMethods: factors.totp ? ['totp', 'recovery'] : ['passkey', 'recovery'],
          recentLoginUntil: null,
          factors,
        },
      })
    );

  it('warns that removing the only factor disables two-factor authentication', async () => {
    server.use(list([PASSKEYS[0]]), meWith({ totp: null, passkeys: 1, passkeysUsable: true }));
    const { user } = render(<Passkeys />);
    await screen.findByText('MacBook Touch ID');

    await user.click(screen.getByRole('button', { name: 'Remove MacBook Touch ID' }));

    expect(
      await screen.findByText(/is your only passkey, so removing it disables two-factor/)
    ).toBeInTheDocument();
  });

  it('tells a passkey-only account its other passkeys are unaffected', async () => {
    server.use(list(PASSKEYS), meWith({ totp: null, passkeys: 2, passkeysUsable: true }));
    const { user } = render(<Passkeys />);
    await screen.findByText('MacBook Touch ID');

    await user.click(screen.getByRole('button', { name: 'Remove MacBook Touch ID' }));

    expect(await screen.findByText(/Your other passkeys are unaffected/)).toBeInTheDocument();
  });

  it('will not submit a removal until the step-up is filled in', async () => {
    let called = false;
    server.use(
      list(PASSKEYS),
      http.post('/admin/mfa/passkeys/remove', () => {
        called = true;
        return new HttpResponse(null, { status: 204 });
      })
    );
    const { user } = render(<Passkeys />);
    await screen.findByText('MacBook Touch ID');

    await user.click(screen.getAllByRole('button', { name: /^Remove .+/ })[0]);
    await screen.findByRole('alertdialog', { name: 'Remove this passkey?' });
    await user.type(await screen.findByLabelText('Authentication code*'), '12345');

    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    expect(called).toBe(false);
  });

  it('shows the server message in the dialog when a removal is refused', async () => {
    server.use(
      list(PASSKEYS),
      http.post('/admin/mfa/passkeys/remove', () =>
        mfaRefusal('MFA_REAUTH_INVALID', 'Step-up expired', 403)
      )
    );
    const { user } = render(<Passkeys />);
    await screen.findByText('MacBook Touch ID');

    await confirmRemoval(user);

    expect(
      await screen.findByText(/Your confirmation expired or was already used/)
    ).toBeInTheDocument();
    // The row must survive, and so must the dialog: a refused step-up is a retry, not a dead end.
    expect(screen.getByText('MacBook Touch ID')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog', { name: 'Remove this passkey?' })).toBeInTheDocument();
  });

  it('shows the read error instead of the table or the empty state', async () => {
    server.use(
      http.get('/admin/mfa/passkeys', () =>
        HttpResponse.json(
          { error: { status: 500, name: 'InternalServerError', message: 'boom', details: {} } },
          { status: 500 }
        )
      )
    );
    render(<Passkeys />);

    expect(await screen.findByText('boom')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(/^No passkeys\./)).not.toBeInTheDocument();
  });

  it('registers a passkey: options, ceremony, then the name and the response', async () => {
    let passkeys: Passkey[] = [];
    const optionBodies: Array<Record<string, unknown>> = [];
    const optionHeaders: Array<string | null> = [];
    const registerBodies: Array<Record<string, unknown>> = [];
    const registerHeaders: Array<string | null> = [];
    server.use(
      http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: passkeys })),
      http.post('/admin/mfa/passkeys/options', async ({ request }) => {
        optionBodies.push((await request.json()) as Record<string, unknown>);
        optionHeaders.push(request.headers.get('X-Strapi-Reauth'));
        return HttpResponse.json({ data: OPTIONS });
      }),
      http.post('/admin/mfa/passkeys', async ({ request }) => {
        registerBodies.push((await request.json()) as Record<string, unknown>);
        registerHeaders.push(request.headers.get('X-Strapi-Reauth'));
        passkeys = [
          {
            id: '9',
            name: 'MacBook Touch ID',
            createdAt: '2026-09-09T10:00:00.000Z',
            lastUsedAt: null,
          },
        ];
        return HttpResponse.json({ data: passkeys[0] });
      })
    );
    jest.mocked(startRegistration).mockResolvedValue(REGISTRATION as never);

    const { user } = render(<Passkeys />);
    await screen.findByText(/^No passkeys\./);

    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a passkey' });
    await user.type(screen.getByLabelText('Passkey name*'), 'MacBook Touch ID');
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    await waitFor(() => expect(registerBodies).toHaveLength(1));
    expect(stepUp.bodies).toEqual([{ action: 'mfa.passkeys.add', method: 'totp', code: '123456' }]);
    // The options route checks the token and the registration spends the same one
    expect(optionBodies[0]).toEqual({});
    expect(optionHeaders).toEqual(['step-up-token-1']);
    expect(registerHeaders).toEqual(['step-up-token-1']);
    expect(jest.mocked(startRegistration)).toHaveBeenCalledWith({ optionsJSON: OPTIONS });
    expect(registerBodies[0]).toEqual({ name: 'MacBook Touch ID', registration: REGISTRATION });
    expect(await screen.findByText('Passkey added.')).toBeInTheDocument();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByText('MacBook Touch ID')).toBeInTheDocument();
  });

  it('trims the name and keeps the submit disabled until every field is usable', async () => {
    const registerBodies: Array<Record<string, unknown>> = [];
    server.use(
      list([]),
      http.post('/admin/mfa/passkeys/options', () => HttpResponse.json({ data: OPTIONS })),
      http.post('/admin/mfa/passkeys', async ({ request }) => {
        registerBodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({
          data: { id: '9', name: 'Phone', createdAt: '2026-09-09T10:00:00.000Z', lastUsedAt: null },
        });
      })
    );
    jest.mocked(startRegistration).mockResolvedValue(REGISTRATION as never);

    const { user } = render(<Passkeys />);
    await screen.findByText(/^No passkeys\./);
    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));

    const submit = screen.getByRole('button', { name: 'Add passkey' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Passkey name*'), '  Phone  ');
    expect(submit).toBeDisabled();
    await user.type(await screen.findByLabelText('Authentication code*'), '12345');
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Authentication code*'), '6');
    expect(submit).toBeEnabled();

    fireEvent.click(submit);
    await waitFor(() => expect(registerBodies).toHaveLength(1));
    expect(registerBodies[0].name).toBe('Phone');
  });

  it('shows the server refusal inline and keeps the dialog open', async () => {
    server.use(
      list([]),
      http.post('/admin/mfa/passkeys/options', () =>
        mfaRefusal('MFA_REAUTH_INVALID', 'Step-up expired', 403)
      )
    );

    const { user } = render(<Passkeys />);
    await screen.findByText(/^No passkeys\./);
    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));
    await user.type(screen.getByLabelText('Passkey name*'), 'Phone');
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    expect(
      await screen.findByText(/Your confirmation expired or was already used/)
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add a passkey' })).toBeInTheDocument();
    expect(jest.mocked(startRegistration)).not.toHaveBeenCalled();
  });

  /**
   * The worst place to get wrong: the authenticator now holds a credential the server refused.
   * `MfaChallenge` has this test for the login side; the registration side had none.
   */
  it('shows the refusal when the server rejects a registration the device completed', async () => {
    server.use(
      list([]),
      http.post('/admin/mfa/passkeys/options', () => HttpResponse.json({ data: OPTIONS })),
      http.post('/admin/mfa/passkeys', () =>
        HttpResponse.json(
          {
            error: {
              status: 400,
              name: 'ValidationError',
              message: 'The passkey could not be verified',
              details: {},
            },
          },
          { status: 400 }
        )
      )
    );
    jest.mocked(startRegistration).mockResolvedValue(REGISTRATION as never);

    const { user } = render(<Passkeys />);
    await screen.findByText(/^No passkeys\./);
    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));
    await user.type(screen.getByLabelText('Passkey name*'), 'Phone');
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    expect(await screen.findByText('The passkey could not be verified')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add a passkey' })).toBeInTheDocument();
    expect(screen.queryByText('Passkey added.')).not.toBeInTheDocument();
    // The registration spent the token, so a retry steps up again with a fresh code.
    expect(await screen.findByLabelText('Authentication code*')).toHaveValue('');
  });

  it('retries a dismissed prompt with the same unspent step-up, without asking for another code', async () => {
    const optionHeaders: Array<string | null> = [];
    server.use(
      list([]),
      http.post('/admin/mfa/passkeys/options', ({ request }) => {
        optionHeaders.push(request.headers.get('X-Strapi-Reauth'));
        return HttpResponse.json({ data: OPTIONS });
      }),
      http.post('/admin/mfa/passkeys', () =>
        HttpResponse.json({
          data: { id: '9', name: 'Phone', createdAt: '2026-09-09T10:00:00.000Z', lastUsedAt: null },
        })
      )
    );
    jest
      .mocked(startRegistration)
      .mockRejectedValueOnce(Object.assign(new Error('dismissed'), { name: 'NotAllowedError' }))
      .mockResolvedValueOnce(REGISTRATION as never);

    const { user } = render(<Passkeys />);
    await screen.findByText(/^No passkeys\./);
    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));
    await user.type(screen.getByLabelText('Passkey name*'), 'Phone');
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    // The options route only checked the token, so the retry needs nothing typed
    expect(await screen.findByText('Your device did not finish. Try again.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Authentication code*')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add passkey' })).toBeEnabled();
    expect(screen.queryByText(/could not create a passkey/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    expect(await screen.findByText('Passkey added.')).toBeInTheDocument();
    expect(stepUp.bodies).toHaveLength(1);
    expect(optionHeaders).toEqual(['step-up-token-1', 'step-up-token-1']);
  });

  it('says so when the authenticator is already registered, and generically otherwise', async () => {
    server.use(
      list([]),
      http.post('/admin/mfa/passkeys/options', () => HttpResponse.json({ data: OPTIONS }))
    );
    jest.mocked(startRegistration).mockRejectedValue(
      Object.assign(new Error('previously registered'), {
        name: 'WebAuthnError',
        code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED',
        cause: Object.assign(new Error('x'), { name: 'InvalidStateError' }),
      })
    );

    const { user } = render(<Passkeys />);
    await screen.findByText(/^No passkeys\./);
    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));
    await user.type(screen.getByLabelText('Passkey name*'), 'Phone');
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    expect(
      await screen.findByText('That device already has a passkey for this account.')
    ).toBeInTheDocument();

    jest
      .mocked(startRegistration)
      .mockRejectedValue(Object.assign(new Error('boom'), { name: 'UnknownError' }));
    // The step-up is still unspent, so the retry reuses it
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }));

    expect(
      await screen.findByText('Your device could not create a passkey. Try again.')
    ).toBeInTheDocument();
  });
});
