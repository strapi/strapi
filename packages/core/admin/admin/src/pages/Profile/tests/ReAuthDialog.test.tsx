import { render, server, screen, waitFor, fireEvent } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { ReAuthDialog } from '../ReAuthDialog';

import { MfaStoreProbe, resetMfaStoreProbe, hasLeakedMfaSecrets } from './MfaStoreProbe';

const CODES = ['ABCDE12345', 'FGHJK67890'];

const gate = (path: string, ok: () => Response) =>
  http.post(path, async ({ request }) => {
    const body = (await request.json()) as { password?: string; code?: string };
    if (body.password !== 'Testing123!') {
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
    if (body.code !== '123456') {
      return HttpResponse.json(
        { error: { status: 400, name: 'ValidationError', message: 'Invalid code', details: {} } },
        { status: 400 }
      );
    }
    return ok();
  });

/**
 * Renders `<ReAuthDialog>` alongside the shared store probe -- see `MfaStoreProbe.tsx` (and the
 * identical rationale on `EnrolDialog.test.tsx`) for why a test needs to inspect
 * `state.adminApi.mutations` directly rather than trusting local component state.
 */
const renderDialog = (props: Parameters<typeof ReAuthDialog>[0]) =>
  render(
    <>
      <MfaStoreProbe />
      <ReAuthDialog {...props} />
    </>
  );

describe('ReAuthDialog', () => {
  beforeEach(() => {
    resetMfaStoreProbe();
    server.use(
      gate('/admin/mfa/recovery-codes', () =>
        HttpResponse.json({ data: { recoveryCodes: CODES } })
      ),
      gate('/admin/mfa/disable', () => new HttpResponse(null, { status: 204 })),
      http.post('/admin/mfa/recovery-codes/ack', () => new HttpResponse(null, { status: 204 }))
    );
  });

  it('requires both the password and a code before submitting', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'disable' });

    const submit = screen.getByRole('button', { name: 'Disable two-factor authentication' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    expect(submit).toBeEnabled();
  });

  it('regenerates, shows the new codes once, and acknowledges', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'regenerate' });

    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    for (const code of CODES) expect(await screen.findByText(code)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    // the freshly issued recovery codes must not outlive the dialog in the Redux store (RTK
    // Query keeps a mutation's `data` around for as long as the hook stays subscribed, and this
    // dialog stays mounted for the whole profile-page session -- see ReAuthDialog.tsx).
    expect(hasLeakedMfaSecrets('Testing123!', ...CODES)).toBe(false);
  });

  /** The old set stops working the moment the new one is issued, so closing before the user says
   * the new codes are saved would leave them with no recovery codes at all. */
  it('refuses to close on the regenerated codes until the user says they are saved', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'regenerate' });

    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    expect(await screen.findByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(await screen.findByText('Save your recovery codes first')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('disables, shows the success toast, and closes', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });

    // Says what disabling takes away, not just that the password is left alone.
    expect(
      screen.getByText(/Your passkeys, recovery codes and trusted devices will be removed/)
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    expect(await screen.findByText('Two-factor authentication disabled.')).toBeInTheDocument();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows the server error and keeps the form on a wrong code', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'disable' });

    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '000000');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    expect(await screen.findByText('Invalid code')).toBeInTheDocument();
    expect(screen.getByLabelText('Authentication code*')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disable two-factor authentication' })).toBeEnabled();
    // In the code field's own error slot, with focus on the field the user retypes.
    const codeInput = screen.getByLabelText('Authentication code*');
    expect(codeInput).toHaveAccessibleDescription(expect.stringContaining('Invalid code'));
    await waitFor(() => expect(codeInput).toHaveFocus());
  });

  it('shows the server error and keeps the form when regenerating recovery codes fails', async () => {
    server.use(
      http.post('/admin/mfa/recovery-codes', () =>
        HttpResponse.json(
          { error: { status: 400, name: 'ValidationError', message: 'Invalid code', details: {} } },
          { status: 400 }
        )
      )
    );
    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'regenerate' });

    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '000000');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    expect(await screen.findByText('Invalid code')).toBeInTheDocument();
    expect(screen.queryByTestId('mfa-recovery-code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate new recovery codes' })).toBeEnabled();
  });

  it('trims surrounding whitespace off the code before sending it to regenerate recovery codes', async () => {
    let capturedBody: { password?: string; code?: string } | undefined;
    server.use(
      http.post('/admin/mfa/recovery-codes', async ({ request }) => {
        capturedBody = (await request.json()) as { password?: string; code?: string };
        return HttpResponse.json({ data: { recoveryCodes: CODES } });
      })
    );

    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'regenerate' });
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    // A pasted TOTP or recovery code commonly picks up a stray leading/trailing space.
    await user.type(screen.getByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    await screen.findByText(CODES[0]);
    expect(capturedBody?.code).toBe('123456');
  });

  it('removes the authenticator app, shows the success toast, and closes', async () => {
    let capturedBody: { password?: string; code?: string } | undefined;
    server.use(
      http.post('/admin/mfa/totp/remove', async ({ request }) => {
        capturedBody = (await request.json()) as { password?: string; code?: string };
        return new HttpResponse(null, { status: 204 });
      })
    );

    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'removeTotp' });
    expect(screen.getByText(/Your passkeys and recovery codes stay/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Remove authenticator app' }));

    expect(await screen.findByText('Authenticator app removed.')).toBeInTheDocument();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(capturedBody).toEqual({ password: 'Testing123!', code: '123456' });
  });

  it('explains why the app cannot be removed while the passkeys cannot be used', async () => {
    server.use(
      http.post('/admin/mfa/totp/remove', () =>
        HttpResponse.json(
          {
            error: {
              status: 400,
              name: 'ValidationError',
              message: 'Your passkeys cannot be used to log in right now.',
              details: { code: 'MFA_TOTP_ONLY_USABLE_FACTOR' },
            },
          },
          { status: 400 }
        )
      )
    );

    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'removeTotp' });
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Remove authenticator app' }));

    expect(
      await screen.findByText(
        'Your passkeys cannot be used to log in right now, so your authenticator app cannot be removed.'
      )
    ).toBeInTheDocument();
  });

  it('trims surrounding whitespace off the code before sending it to disable', async () => {
    let capturedBody: { password?: string; code?: string } | undefined;
    server.use(
      http.post('/admin/mfa/disable', async ({ request }) => {
        capturedBody = (await request.json()) as { password?: string; code?: string };
        return new HttpResponse(null, { status: 204 });
      })
    );

    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(capturedBody?.code).toBe('123456');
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
                  status: 400,
                  name: 'ValidationError',
                  message: 'Could not save the acknowledgement',
                  details: {},
                },
              },
              { status: 400 }
            )
          : new HttpResponse(null, { status: 204 })
      )
    );

    const { user } = renderDialog({ open: true, onClose, intent: 'regenerate' });
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    for (const code of CODES) expect(await screen.findByText(code)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    expect(await screen.findByText('Could not save the acknowledgement')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    for (const code of CODES) expect(screen.getByText(code)).toBeInTheDocument();

    shouldFail = false;
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('does not leak the recovery codes into the store when the dialog unmounts before acknowledging', async () => {
    // Simulates the whole page unmounting the dialog directly -- browser Back, or an app
    // redirect -- while it's open on the codes step, i.e. `close()` never runs at all. The
    // captured store outlives the unmounted component tree, so this reads it after `unmount()`.
    const { user, unmount } = renderDialog({
      open: true,
      onClose: jest.fn(),
      intent: 'regenerate',
    });

    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    for (const code of CODES) expect(await screen.findByText(code)).toBeInTheDocument();

    unmount();

    expect(hasLeakedMfaSecrets('Testing123!', ...CODES)).toBe(false);
  });

  it('submits once when Enter is pressed in the code field', async () => {
    // This form has two blocking fields (password and code) and, unlike EnrolDialog's
    // single-field forms, needs the submit button's `type="submit"` for Enter to do anything at
    // all -- see ReAuthDialog.tsx's comment on the HTML implicit-submission algorithm. Regression
    // test for that: before the fix, this Enter press submitted nothing.
    let disableRequestCount = 0;
    server.use(
      http.post('/admin/mfa/disable', async () => {
        disableRequestCount += 1;
        return new HttpResponse(null, { status: 204 });
      })
    );

    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456{Enter}');

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(disableRequestCount).toBe(1);
  });

  it('does not post the disable request twice when the submit button is clicked twice while one is pending', async () => {
    // `fireEvent.click` dispatches a real `MouseEvent` (unlike `user.click`'s `PointerEvent`, see
    // EnrolDialog.tsx's comment on this suite's polyfill), so on this `type="submit"` button it
    // also reaches the form's native submit default action -- a single real click already fires
    // `handleSubmit` via both `onClick` and `onSubmit`. Clicking twice compounds that with a
    // genuine double-click, which is what the synchronous `inFlightRef` guard exists for (a
    // state-based `isLoading` guard is stale for calls this close together, see ReAuthDialog.tsx).
    let disableRequestCount = 0;
    server.use(
      http.post('/admin/mfa/disable', async () => {
        disableRequestCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return new HttpResponse(null, { status: 204 });
      })
    );

    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });
    await user.type(screen.getByLabelText('Current password*'), 'Testing123!');
    await user.type(screen.getByLabelText('Authentication code*'), '123456');

    const submit = screen.getByRole('button', { name: 'Disable two-factor authentication' });
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(disableRequestCount).toBe(1);
  });
});
