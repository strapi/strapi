import { render, server, screen, waitFor, fireEvent } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { mfaRefusal, mockStepUp } from '../../../components/StepUp/tests/stepUpHandlers';
import { ReAuthDialog } from '../ReAuthDialog';

import { MfaStoreProbe, resetMfaStoreProbe, hasLeakedMfaSecrets } from './MfaStoreProbe';

const CODES = ['ABCDE12345', 'FGHJK67890'];

/** A sensitive route that answers `ok()` only with a step-up token in its header. */
const gate = (path: string, ok: () => Response) =>
  http.post(path, ({ request }) => {
    if (!request.headers.get('X-Strapi-Reauth')?.startsWith('step-up-token-')) {
      return mfaRefusal('MFA_REAUTH_REQUIRED', 'Step-up required');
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
  let stepUp: ReturnType<typeof mockStepUp>['record'];

  beforeEach(() => {
    resetMfaStoreProbe();
    const mock = mockStepUp();
    stepUp = mock.record;
    server.use(
      ...mock.handlers,
      gate('/admin/mfa/recovery-codes', () =>
        HttpResponse.json({ data: { recoveryCodes: CODES } })
      ),
      gate('/admin/mfa/disable', () => new HttpResponse(null, { status: 204 })),
      http.post('/admin/mfa/recovery-codes/ack', () => new HttpResponse(null, { status: 204 }))
    );
  });

  it('requires a code before submitting, and never asks an enrolled account for its password', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'disable' });

    const submit = screen.getByRole('button', { name: 'Disable two-factor authentication' });
    expect(submit).toBeDisabled();
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    expect(submit).toBeEnabled();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
  });

  it('steps up for the intent it performs and spends the token on it', async () => {
    let header: string | null = null;
    server.use(
      http.post('/admin/mfa/disable', ({ request }) => {
        header = request.headers.get('X-Strapi-Reauth');
        return new HttpResponse(null, { status: 204 });
      })
    );
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(stepUp.bodies).toEqual([{ action: 'mfa.disable', method: 'totp', code: '123456' }]);
    expect(header).toBe('step-up-token-1');
  });

  it('regenerates, shows the new codes once, and acknowledges', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'regenerate' });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    for (const code of CODES) expect(await screen.findByText(code)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /saved these codes/i }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    // the freshly issued recovery codes must not outlive the dialog in the Redux store (RTK
    // Query keeps a mutation's `data` around for as long as the hook stays subscribed, and this
    // dialog stays mounted for the whole profile-page session -- see ReAuthDialog.tsx).
    expect(hasLeakedMfaSecrets('step-up-token-1', ...CODES)).toBe(false);
  });

  /** The old set stops working the moment the new one is issued, so closing before the user says
   * the new codes are saved would leave them with no recovery codes at all. */
  it('refuses to close on the regenerated codes until the user says they are saved', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'regenerate' });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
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

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    expect(await screen.findByText('Two-factor authentication disabled.')).toBeInTheDocument();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows the server error and keeps the form on a wrong code', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'disable' });

    await user.type(await screen.findByLabelText('Authentication code*'), '000000');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    expect(await screen.findByText(/That code was not accepted/)).toBeInTheDocument();
    // In the code field's own error slot, emptied for a fresh code, with focus on it.
    const codeInput = screen.getByLabelText('Authentication code*');
    expect(codeInput).toHaveValue('');
    expect(codeInput).toHaveAccessibleDescription(
      expect.stringContaining('That code was not accepted')
    );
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

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    expect(await screen.findByText('Invalid code')).toBeInTheDocument();
    expect(screen.queryByTestId('mfa-recovery-code')).not.toBeInTheDocument();
    // The token is spent: the next try takes a fresh code
    await user.type(screen.getByLabelText('Authentication code*'), '123456');
    expect(screen.getByRole('button', { name: 'Generate new recovery codes' })).toBeEnabled();
  });

  it('trims surrounding whitespace off the code before stepping up to regenerate recovery codes', async () => {
    const { user } = renderDialog({ open: true, onClose: jest.fn(), intent: 'regenerate' });
    // A pasted TOTP or recovery code commonly picks up a stray leading/trailing space.
    await user.type(await screen.findByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    await screen.findByText(CODES[0]);
    expect(stepUp.bodies[0]).toEqual({
      action: 'mfa.recovery-codes.regenerate',
      method: 'totp',
      code: '123456',
    });
  });

  it('removes the authenticator app, shows the success toast, and closes', async () => {
    let capturedBody: unknown;
    let header: string | null = null;
    server.use(
      http.post('/admin/mfa/totp/remove', async ({ request }) => {
        capturedBody = await request.json();
        header = request.headers.get('X-Strapi-Reauth');
        return new HttpResponse(null, { status: 204 });
      })
    );

    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'removeTotp' });
    expect(screen.getByText(/Your passkeys and recovery codes stay/)).toBeInTheDocument();
    await user.type(await screen.findByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Remove authenticator app' }));

    expect(await screen.findByText('Authenticator app removed.')).toBeInTheDocument();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(stepUp.bodies[0]).toMatchObject({ action: 'mfa.totp.remove', code: '123456' });
    expect(header).toBe('step-up-token-1');
    expect(capturedBody).toEqual({});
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
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Remove authenticator app' }));

    expect(
      await screen.findByText(
        'Your passkeys cannot be used to log in right now, so your authenticator app cannot be removed.'
      )
    ).toBeInTheDocument();
  });

  it('trims surrounding whitespace off the code before stepping up to disable', async () => {
    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });
    await user.type(await screen.findByLabelText('Authentication code*'), ' 123456 ');
    await user.click(screen.getByRole('button', { name: 'Disable two-factor authentication' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(stepUp.bodies[0]?.code).toBe('123456');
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
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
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

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));

    for (const code of CODES) expect(await screen.findByText(code)).toBeInTheDocument();

    unmount();

    expect(hasLeakedMfaSecrets('step-up-token-1', ...CODES)).toBe(false);
  });

  it('submits once when Enter is pressed in the code field', async () => {
    // The submit button is `type="submit"` so Enter submits; the click handler and the native
    // submit both fire, and the synchronous guard keeps it to one request.
    let disableRequestCount = 0;
    server.use(
      http.post('/admin/mfa/disable', async () => {
        disableRequestCount += 1;
        return new HttpResponse(null, { status: 204 });
      })
    );

    const onClose = jest.fn();
    const { user } = renderDialog({ open: true, onClose, intent: 'disable' });
    await user.type(await screen.findByLabelText('Authentication code*'), '123456{Enter}');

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
    await user.type(await screen.findByLabelText('Authentication code*'), '123456');

    const submit = screen.getByRole('button', { name: 'Disable two-factor authentication' });
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(disableRequestCount).toBe(1);
  });
});
