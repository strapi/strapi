import { render, server, screen, waitFor, fireEvent } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { mockStepUp } from '../../../components/StepUp/tests/stepUpHandlers';
import { EnrolDialog } from '../EnrolDialog';

import {
  MfaStoreProbe,
  resetMfaStoreProbe,
  hasLeakedMfaSecrets as hasLeakedSecrets,
} from './MfaStoreProbe';

const SECRET = 'JBSWY3DPEHPK3PXP';
/** How the dialog shows it: in groups of four. */
const SHOWN_SECRET = 'JBSW Y3DP EHPK 3PXP';
const URI = `otpauth://totp/Strapi:test%40testing.com?secret=${SECRET}&issuer=Strapi`;
const CODES = ['ABCDE12345', 'FGHJK67890'];

const renderDialog = (props: Parameters<typeof EnrolDialog>[0]) =>
  render(
    <>
      <MfaStoreProbe />
      <EnrolDialog {...props} />
    </>
  );

/** True if any cached mutation result still carries the secret, the otpauth URI, a code, the
 * password or a step-up token. The probe stringifies whole mutation entries, so `originalArgs`
 * (which holds the token of `/mfa/enrol`) is covered too. */
const hasLeakedMfaSecrets = () =>
  hasLeakedSecrets(SECRET, URI, 'Testing123!', 'step-up-token-1', ...CODES);

describe('EnrolDialog', () => {
  let stepUp: ReturnType<typeof mockStepUp>['record'];

  beforeEach(() => {
    resetMfaStoreProbe();
    // A first enrolment: an account with no factor steps up with its password
    const mock = mockStepUp({ methods: ['password'] });
    stepUp = mock.record;
    server.use(
      ...mock.handlers,
      http.post('/admin/mfa/enrol', async ({ request }) => {
        if (!request.headers.get('X-Strapi-Reauth')) {
          return HttpResponse.json(
            {
              error: {
                status: 400,
                name: 'ValidationError',
                message: 'Step-up required',
                details: { code: 'MFA_REAUTH_REQUIRED' },
              },
            },
            { status: 400 }
          );
        }
        return HttpResponse.json({ data: { secret: SECRET, otpauthUri: URI } });
      }),
      http.post('/admin/mfa/enrol/verify', async ({ request }) => {
        const body = (await request.json()) as { code?: string };
        if (body.code !== '123456') {
          return HttpResponse.json(
            {
              error: { status: 400, name: 'ValidationError', message: 'Invalid code', details: {} },
            },
            { status: 400 }
          );
        }
        return HttpResponse.json({ data: { recoveryCodes: CODES } });
      }),
      http.post('/admin/mfa/recovery-codes/ack', () => new HttpResponse(null, { status: 204 }))
    );
  });

  it('walks password, scan, verify, recovery codes, acknowledge', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose });

    expect(
      screen.getByRole('dialog', { name: 'Set up two-factor authentication' })
    ).toBeInTheDocument();

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // step 2: the QR code and the manual key, never the raw URI as plain text or in an attribute
    expect(await screen.findByRole('img', { name: /scan this qr code/i })).toBeInTheDocument();
    expect(screen.getByText(SHOWN_SECRET)).toBeInTheDocument();
    expect(screen.queryByText(URI)).not.toBeInTheDocument();
    // `document.body.innerHTML` serialises `&` as `&amp;`, so an attribute leak of the full
    // URI would render as `...secret=...&amp;issuer=Strapi` and asserting on the raw `URI`
    // string (with a literal `&`) would pass even though the secret leaked. Assert on the
    // `otpauth://totp/...?secret=...` prefix instead, which contains no character HTML escapes.
    expect(document.body.innerHTML).not.toContain(URI.split('&')[0]);

    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    // step 3: codes shown once, acknowledgement mandatory
    CODES.forEach((code) => expect(screen.getByText(code)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());

    // the secret, otpauth URI and recovery codes must not outlive the dialog in the Redux store
    // (RTK Query keeps a mutation's `data` around for as long as the hook stays subscribed, and
    // this dialog stays mounted for the whole profile-page session -- see EnrolDialog.tsx).
    expect(hasLeakedMfaSecrets()).toBe(false);
  });

  it('steps up with the password on a fresh enrolment and sends only the token to /mfa/enrol', async () => {
    let enrolBody: unknown;
    let header: string | null = null;
    server.use(
      http.post('/admin/mfa/enrol', async ({ request }) => {
        enrolBody = await request.json();
        header = request.headers.get('X-Strapi-Reauth');
        return HttpResponse.json({ data: { secret: SECRET, otpauthUri: URI } });
      })
    );
    const { user } = renderDialog({ open: true, onClose: jest.fn() });

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await screen.findByText(SHOWN_SECRET);
    expect(stepUp.bodies).toEqual([
      { action: 'mfa.enrol', method: 'password', password: 'Testing123!' },
    ]);
    expect(header).toBe('step-up-token-1');
    expect(enrolBody).toEqual({});
  });

  /** A 16-to-32 character key typed by hand needs groups to keep one's place, and a way to copy
   * the bare key; focus moves to the new step so it is announced. */
  it('groups the manual key, copies it bare, and moves focus to the scan step', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    const { user } = renderDialog({ open: true, onClose: jest.fn() });
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    try {
      await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

      expect(await screen.findByTestId('mfa-manual-key')).toHaveTextContent(SHOWN_SECRET);
      await waitFor(() =>
        expect(screen.getByText(/Scan this QR code with your authenticator app, or/)).toHaveFocus()
      );

      fireEvent.click(screen.getByRole('button', { name: 'Copy key' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(SECRET));
    } finally {
      if (original) {
        Object.defineProperty(navigator, 'clipboard', original);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }
  });

  it('renders the QR code with a scannable quiet zone and a larger size', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn() });

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    const svg = await screen.findByRole('img', { name: /scan this qr code/i });

    // qrcode.react (node_modules/qrcode.react/lib/esm/index.js) renders
    // `<svg width={size} height={size} viewBox="0 0 numCells numCells">` with a background
    // <path> covering the whole viewBox followed by a foreground <path> whose `d` comes from
    // `generatePath(cells, margin)`. That function's very first drawing command is
    // `M${start + margin} ${y + margin}h...`, and the top-left finder pattern always makes
    // module (0,0) dark -- so a `marginSize` of 4 (the QR spec's required quiet zone) must show
    // up as the foreground path starting at "M4 " (never "M0 "). Without a quiet zone the dark
    // modules run flush to the SVG's edge, and framed by this dialog's dark `Box` in dark mode a
    // real authenticator app commonly fails to scan it.
    expect(svg).toHaveAttribute('width', '260');
    expect(svg).toHaveAttribute('height', '260');

    const paths = svg.querySelectorAll('path');
    expect(paths).toHaveLength(2);
    const [backgroundPath, foregroundPath] = paths;
    expect(backgroundPath).toHaveAttribute('d', expect.stringMatching(/^M0,0/));
    expect(foregroundPath).toHaveAttribute('d', expect.stringMatching(/^M4[ ,]/));
  });

  it('shows the credentials error on a wrong password and stays on step 1', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn() });

    await user.type(await screen.findByLabelText('Your password*'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
    expect(screen.getByLabelText('Your password*')).toBeInTheDocument();
    // The in-flight guard must clear on the error path too, or the dialog is dead from here on.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('shows the generic error on a wrong code and stays on the scan step with the same secret', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn() });

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Authentication code*'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText('Invalid code')).toBeInTheDocument();
    expect(screen.getByText(SHOWN_SECRET)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify' })).toBeEnabled();
  });

  it('words a refused setup code without suggesting a recovery code', async () => {
    server.use(
      http.post('/admin/mfa/enrol/verify', () =>
        HttpResponse.json(
          {
            error: {
              status: 400,
              name: 'ValidationError',
              message: 'Invalid code',
              details: { code: 'MFA_INVALID_CODE' },
            },
          },
          { status: 400 }
        )
      )
    );
    const { user } = renderDialog({ open: true, onClose: jest.fn() });

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Authentication code*'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(
      await screen.findByText(
        'That code was not accepted. Codes change every 30 seconds. Wait for the next one and try again.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/use a recovery code/)).not.toBeInTheDocument();
  });

  it('trims surrounding whitespace off the code before sending it to verify', async () => {
    let capturedBody: { code?: string } | undefined;
    server.use(
      http.post('/admin/mfa/enrol/verify', async ({ request }) => {
        capturedBody = (await request.json()) as { code?: string };
        return HttpResponse.json({ data: { recoveryCodes: CODES } });
      })
    );

    const { user } = renderDialog({ open: true, onClose: jest.fn() });
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    // A pasted TOTP or recovery code commonly picks up a stray leading/trailing space.
    await user.type(await screen.findByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    await screen.findByText(CODES[0]);
    expect(capturedBody?.code).toBe('123456');
  });

  it('does not post the enrol request twice when Enter is pressed again while one is pending', async () => {
    let enrolRequestCount = 0;
    server.use(
      http.post('/admin/mfa/enrol', async () => {
        enrolRequestCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return HttpResponse.json({ data: { secret: SECRET, otpauthUri: URI } });
      })
    );

    const { user } = renderDialog({ open: true, onClose: jest.fn() });
    const passwordInput = await screen.findByLabelText('Your password*');
    await user.type(passwordInput, 'Testing123!');
    const form = passwordInput.closest('form');
    if (!form) {
      throw new Error('expected the password field to live inside a <form>');
    }

    fireEvent.submit(form);
    fireEvent.submit(form);

    await screen.findByText(SHOWN_SECRET);
    expect(enrolRequestCount).toBe(1);
  });

  it('ignores an Enter-key submit on the password step when the password is empty', async () => {
    let enrolRequestCount = 0;
    server.use(
      http.post('/admin/mfa/enrol', async () => {
        enrolRequestCount += 1;
        return HttpResponse.json({ data: { secret: SECRET, otpauthUri: URI } });
      })
    );

    renderDialog({ open: true, onClose: jest.fn() });
    const passwordInput = await screen.findByLabelText('Your password*');
    const form = passwordInput.closest('form');
    if (!form) {
      throw new Error('expected the password field to live inside a <form>');
    }

    fireEvent.submit(form);

    // See the analogous scan-step test below for why this needs a real wait rather than an
    // immediate assertion.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(enrolRequestCount).toBe(0);
    expect(stepUp.bodies).toHaveLength(0);
    expect(screen.getByLabelText('Your password*')).toBeInTheDocument();
  });

  it('does not post the verify request twice when Enter is pressed again while one is pending', async () => {
    let verifyRequestCount = 0;
    server.use(
      http.post('/admin/mfa/enrol/verify', async () => {
        verifyRequestCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return HttpResponse.json({ data: { recoveryCodes: CODES } });
      })
    );

    const { user } = renderDialog({ open: true, onClose: jest.fn() });
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    const codeInput = await screen.findByLabelText('Authentication code*');
    await user.type(codeInput, '123456');
    const form = codeInput.closest('form');
    if (!form) {
      throw new Error('expected the code field to live inside a <form>');
    }

    // Simulates pressing Enter twice in a row: `fireEvent.submit` dispatches a real `submit`
    // event, which is how a real browser (not `user.click`, see EnrolDialog.tsx's comment on
    // this suite's `PointerEvent` polyfill) reacts to Enter in a text field.
    fireEvent.submit(form);
    fireEvent.submit(form);

    await screen.findByRole('checkbox');
    expect(verifyRequestCount).toBe(1);
  });

  it('ignores an Enter-key submit while the code is too short to pass the button gate', async () => {
    let verifyRequestCount = 0;
    server.use(
      http.post('/admin/mfa/enrol/verify', async () => {
        verifyRequestCount += 1;
        return HttpResponse.json({ data: { recoveryCodes: CODES } });
      })
    );

    const { user } = renderDialog({ open: true, onClose: jest.fn() });
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    const codeInput = await screen.findByLabelText('Authentication code*');
    await user.type(codeInput, '123');
    const form = codeInput.closest('form');
    if (!form) {
      throw new Error('expected the code field to live inside a <form>');
    }

    fireEvent.submit(form);

    // Give a wrongly-unguarded handler time to actually reach the mocked network layer before
    // asserting it never did -- `fireEvent.submit` only flushes the synchronous part of the
    // (async) handler, so asserting immediately would pass trivially regardless of the guard.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(verifyRequestCount).toBe(0);
    expect(screen.getByLabelText('Authentication code*')).toBeInTheDocument();
  });

  it('shows the acknowledge error and stays on the codes step when saving fails, then closes once it succeeds', async () => {
    const onClose = jest.fn();
    let shouldFail = true;
    server.use(
      http.post('/admin/mfa/recovery-codes/ack', () =>
        shouldFail
          ? HttpResponse.json(
              {
                error: {
                  status: 500,
                  name: 'InternalError',
                  message: 'Something went wrong',
                  details: {},
                },
              },
              { status: 500 }
            )
          : new HttpResponse(null, { status: 204 })
      )
    );

    const { user } = renderDialog({ open: true, onClose });
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled();
    CODES.forEach((code) => expect(screen.getByText(code)).toBeInTheDocument());

    shouldFail = false;
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('forgets the secret when closed before finishing', async () => {
    const onClose = jest.fn();
    const { user, rerender } = renderDialog({ open: true, onClose });

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText(SHOWN_SECRET);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(hasLeakedMfaSecrets()).toBe(false);

    // `<EnrolDialog>` is mounted for the whole profile-page session in production (see
    // TwoFactorSection.tsx) -- only its `open` prop toggles -- so re-opening it here means
    // toggling `open` on the *same* instance, not remounting a fresh one (a fresh instance would
    // trivially start clean regardless of whether `reset()` actually clears anything).
    rerender(
      <>
        <MfaStoreProbe />
        <EnrolDialog open={false} onClose={onClose} />
      </>
    );
    rerender(
      <>
        <MfaStoreProbe />
        <EnrolDialog open onClose={onClose} />
      </>
    );
    expect(await screen.findByLabelText('Your password*')).toHaveValue('');
    expect(screen.queryByText(SHOWN_SECRET)).not.toBeInTheDocument();
  });

  it('does not leak the secret into the store when the dialog unmounts without closing', async () => {
    // Simulates the whole page unmounting the dialog directly -- browser Back, or an app
    // redirect -- while it's open on the scan step, i.e. `close()` never runs at all. The
    // captured store outlives the unmounted component tree, so this reads it after `unmount()`.
    const { user, unmount } = renderDialog({ open: true, onClose: jest.fn() });

    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText(SHOWN_SECRET);

    unmount();

    expect(hasLeakedMfaSecrets()).toBe(false);
  });

  describe('replace mode', () => {
    // An enrolled account steps up with a second factor, never its password
    beforeEach(() => {
      const mock = mockStepUp({ methods: ['totp', 'recovery'] });
      stepUp = mock.record;
      server.use(...mock.handlers);
    });

    it('titles itself Replace authenticator and asks for a code on the first step', async () => {
      renderDialog({ open: true, onClose: jest.fn(), mode: 'replace' });

      expect(screen.getByRole('dialog', { name: 'Replace authenticator' })).toBeInTheDocument();
      expect(await screen.findByLabelText('Authentication code*')).toHaveAttribute(
        'autocomplete',
        'one-time-code'
      );
      expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
      expect(screen.getByText(/keeps working until you verify the new one/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    });

    it('steps up with the trimmed code, then verifies and shows the new codes', async () => {
      let enrolBody: unknown;
      server.use(
        http.post('/admin/mfa/enrol', async ({ request }) => {
          enrolBody = await request.json();
          return HttpResponse.json({ data: { secret: SECRET, otpauthUri: URI } });
        }),
        http.post('/admin/mfa/enrol/verify', () =>
          HttpResponse.json({ data: { recoveryCodes: ['AAAAA-BBBBB'], replaced: true } })
        )
      );
      const { user } = renderDialog({ open: true, onClose: jest.fn(), mode: 'replace' });

      await user.type(await screen.findByLabelText('Authentication code*'), ' 123456 ');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

      await screen.findByTestId('mfa-manual-key');
      expect(stepUp.bodies).toEqual([{ action: 'mfa.enrol', method: 'totp', code: '123456' }]);
      expect(enrolBody).toEqual({});

      await user.type(screen.getByLabelText('Authentication code*'), '123456');
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

      expect(await screen.findByTestId('mfa-recovery-code')).toHaveTextContent('AAAAA-BBBBB');
    });

    it('keeps the Continue button disabled until a 6+ character code is present', async () => {
      const { user } = renderDialog({ open: true, onClose: jest.fn(), mode: 'replace' });

      await user.type(await screen.findByLabelText('Authentication code*'), '12345');
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
      await user.type(screen.getByLabelText('Authentication code*'), '6');
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    });
  });

  // The codes are shown exactly once and are the only way back into a locked-out account, so a
  // stray Escape must not destroy them. It is refused with an explanation rather than silently
  // swallowed, so the user is not left wondering why the dialog will not close.
  it('refuses to close on Escape while the recovery codes are on screen, and says why', async () => {
    const onClose = jest.fn();
    server.use(
      http.post('/admin/mfa/enrol/verify', () =>
        HttpResponse.json({ data: { recoveryCodes: CODES } })
      )
    );

    const { user } = renderDialog({ open: true, onClose });
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    // On the codes step.
    await screen.findByRole('checkbox');

    await user.keyboard('{Escape}');

    expect(await screen.findByText('Save your recovery codes first')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // Still open, codes still visible.
    expect(screen.getByText(CODES[0])).toBeInTheDocument();
  });

  /**
   * `TwoFactorSection` mounts one instance for enrol *and* replace, for the whole page visit, so a
   * warning earned by an Escape in one run must not show in the next.
   */
  it('does not carry a dismissal warning into the next run of the same dialog', async () => {
    const onClose = jest.fn();
    server.use(
      http.post('/admin/mfa/enrol/verify', () =>
        HttpResponse.json({ data: { recoveryCodes: CODES } })
      )
    );

    const reachCodes = async (user: ReturnType<typeof renderDialog>['user']) => {
      await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      await user.type(await screen.findByLabelText('Authentication code*'), '123456');
      await user.click(screen.getByRole('button', { name: 'Verify' }));
      await screen.findByRole('checkbox');
    };

    const { user, rerender } = renderDialog({ open: true, onClose });
    await reachCodes(user);
    await user.keyboard('{Escape}');
    expect(await screen.findByText('Save your recovery codes first')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    // The parent closes it and later opens the same instance again.
    rerender(
      <>
        <MfaStoreProbe />
        <EnrolDialog open={false} onClose={onClose} />
      </>
    );
    rerender(
      <>
        <MfaStoreProbe />
        <EnrolDialog open onClose={onClose} />
      </>
    );
    await reachCodes(user);

    expect(screen.queryByText('Save your recovery codes first')).not.toBeInTheDocument();
  });

  /**
   * Every exit is blocked on the codes step, and the only way out was a successful acknowledge. If
   * that request failed, the user was trapped in a modal holding codes they must not lose, with 2FA
   * already on, until they reloaded the browser. Ticking the box is their assertion that the codes
   * are saved; the request is bookkeeping.
   */
  it('lets the user leave once they have ticked the box, even when acknowledging failed', async () => {
    const onClose = jest.fn();
    server.use(
      http.post('/admin/mfa/recovery-codes/ack', () =>
        HttpResponse.json(
          { error: { status: 500, name: 'InternalError', message: 'boom', details: {} } },
          { status: 500 }
        )
      )
    );

    const { user } = renderDialog({ open: true, onClose });
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    // Before the box is ticked, a dismissal is still refused, and says why.
    await screen.findByRole('checkbox');
    await user.keyboard('{Escape}');
    expect(await screen.findByText('Save your recovery codes first')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('boom')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
