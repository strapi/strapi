import { within } from '@testing-library/react';
import { render, server, screen, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { createIntl } from 'react-intl';

import { formatMfaNotice } from '../../../features/MfaNotices';
import { TwoFactorSection } from '../TwoFactorSection';

import type { MfaEventNotice, MfaRecentEvent } from '../../../../../shared/contracts/mfa';

/**
 * A standalone `IntlShape` (no `messages`, so every id falls back to its `defaultMessage`,
 * matching the real app's `LanguageProvider messages={{}}` in `@tests/utils`) lets us build the
 * exact string `formatMfaNotice` produces, so the assertions below don't hardcode copy that
 * already lives in `MfaNotices.tsx`.
 */
const intl = createIntl({ locale: 'en', messages: {} });
const expectFormattedNotice = (notice: MfaEventNotice) =>
  formatMfaNotice(notice, intl.formatMessage, intl.formatDate);

const status = (overrides = {}) =>
  http.get('/admin/mfa/me', () =>
    HttpResponse.json({
      data: {
        enabled: false,
        enabledAt: null,
        recoveryCodesRemaining: 0,
        codesAcknowledged: false,
        required: false,
        graceUntil: null,
        trustedDevicesEnabled: false,
        passkeysEnabled: false,
        // Always on the wire from `/mfa/me`; the fixture omitted it.
        hasLocalPassword: true,
        reauthMethods: ['totp', 'recovery'],
        recentLoginUntil: null,
        ...overrides,
      },
    })
  );

/**
 * The shared test render wraps every component in the full admin app chrome
 * (`NotificationsProvider`'s "alt+T" section, and the design system's permanent
 * `#live-region-log` / `#live-region-status` / `#live-region-alert` elements). Those are
 * siblings of whatever we render, not descendants of it, and the `#live-region-status` node
 * always carries `role="status"` even when empty -- so a bare `getByRole('status')` is
 * ambiguous the moment our own status-variant `Alert` mounts, and `container` is never empty
 * even when this component itself renders `null`. Wrapping the component under test in our own
 * marker element sidesteps both: the marker only ever contains what `TwoFactorSection` itself
 * renders.
 */
const renderSection = () => {
  const { getByTestId, ...utils } = render(
    <div data-testid="mfa-section-root">
      <TwoFactorSection />
    </div>
  );

  return { root: getByTestId('mfa-section-root'), ...utils };
};

describe('TwoFactorSection', () => {
  // A non-404 failure is a transient fault, not a feature that is switched off. Returning null
  // for both erased the whole section on a 500: the page then said nothing about two-factor
  // authentication at all, and a user could not tell a broken request from an account that is
  // simply not enrolled.
  it('shows an error instead of vanishing when the status request fails', async () => {
    server.use(http.get('/admin/mfa/me', () => new HttpResponse(null, { status: 500 })));
    renderSection();

    expect(
      await screen.findByRole('heading', { name: 'Two-factor authentication' })
    ).toBeInTheDocument();
    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
  });

  it('renders nothing at all when the feature is off (404)', async () => {
    server.use(
      http.get('/admin/mfa/me', () =>
        HttpResponse.json(
          {
            data: null,
            error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
          },
          { status: 404 }
        )
      )
    );
    renderSection();

    // Not the error state above: a 404 means the feature does not exist on this instance, so
    // there is nothing to report and the section stays absent entirely.
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Two-factor authentication' })
      ).not.toBeInTheDocument()
    );
    expect(screen.queryByText(/could not be loaded/i)).not.toBeInTheDocument();
  });

  it('renders nothing while the feature is off (404)', async () => {
    server.use(
      http.get('/admin/mfa/me', () =>
        HttpResponse.json(
          {
            data: null,
            error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
          },
          { status: 404 }
        )
      )
    );
    const { root } = renderSection();

    await waitFor(() => expect(root).toBeEmptyDOMElement());
  });

  it('does not ask for security events on an instance where the feature is off', async () => {
    // `MfaNotices` already skips this; the profile section fired it anyway, so every profile view
    // on a flag-off instance left a 404 in the network tab for whoever was debugging something else.
    let noticesRequested = false;
    server.use(
      http.get('/admin/mfa/me', () =>
        HttpResponse.json(
          {
            data: null,
            error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
          },
          { status: 404 }
        )
      ),
      http.get('/admin/mfa/events', () => {
        noticesRequested = true;
        return HttpResponse.json(
          {
            data: null,
            error: { status: 404, name: 'NotFoundError', message: 'Not Found', details: {} },
          },
          { status: 404 }
        );
      })
    );
    const { root } = renderSection();

    await waitFor(() => expect(root).toBeEmptyDOMElement());
    expect(noticesRequested).toBe(false);
  });

  it('shows the disabled state when not enrolled', async () => {
    server.use(status());
    renderSection();

    expect(
      await screen.findByRole('heading', { name: 'Two-factor authentication' })
    ).toBeInTheDocument();
    expect(screen.getByText('Not set up')).toBeInTheDocument();
    expect(screen.queryByText(/recovery codes/i)).not.toBeInTheDocument();
  });

  it('gives the status block the same header row as the other blocks', async () => {
    server.use(status());
    renderSection();

    const header = await screen.findByRole('group', { name: 'Two-factor authentication' });
    expect(
      within(header).getByRole('heading', { level: 2, name: 'Two-factor authentication' })
    ).toBeInTheDocument();
    expect(
      within(header).getByText(
        'Protect your account with a code from an authenticator app each time you log in.'
      )
    ).toBeInTheDocument();
    // The button group is the block's body, below the header, not a header action.
    expect(
      within(header).queryByRole('button', { name: 'Set up two-factor authentication' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Set up two-factor authentication' })
    ).toBeInTheDocument();
  });

  it('shows enabled-since and the recovery code count when enrolled', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 7,
        codesAcknowledged: true,
      })
    );
    renderSection();

    expect(await screen.findByText(/^Enabled/)).toBeInTheDocument();
    expect(screen.getByText('7 recovery codes left')).toBeInTheDocument();
    expect(screen.queryByText('Recovery codes not saved')).not.toBeInTheDocument();
    expect(screen.queryByText('Running low on recovery codes')).not.toBeInTheDocument();
  });

  /** Minor (a): the count strings are ICU plural, not bare `{count}` -- "1 recovery code left". */
  it('shows the singular recovery code count when exactly 1 remains', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 1,
        codesAcknowledged: true,
      })
    );
    renderSection();

    expect(await screen.findByText('1 recovery code left')).toBeInTheDocument();
  });

  it('warns when the recovery codes were never acknowledged', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: false,
      })
    );
    renderSection();

    expect(await screen.findByText('Recovery codes not saved')).toBeInTheDocument();
    expect(screen.getByText(/have not confirmed/i)).toBeInTheDocument();
  });

  it('warns when 3 or fewer recovery codes remain', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 3,
        codesAcknowledged: true,
      })
    );
    renderSection();

    expect(await screen.findByText('Running low on recovery codes')).toBeInTheDocument();
    expect(screen.getByText(/only 3 recovery codes left/i)).toBeInTheDocument();
  });

  it('uses the singular low-codes warning when exactly 1 recovery code remains', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 1,
        codesAcknowledged: true,
      })
    );
    renderSection();

    expect(await screen.findByText('Running low on recovery codes')).toBeInTheDocument();
    expect(screen.getByText(/only 1 recovery code left/i)).toBeInTheDocument();
  });

  it('offers to enable two-factor authentication when not enrolled', async () => {
    server.use(status());
    const { user } = renderSection();

    const enableButton = await screen.findByRole('button', {
      name: 'Set up two-factor authentication',
    });

    await user.click(enableButton);

    expect(
      await screen.findByRole('dialog', { name: 'Set up two-factor authentication' })
    ).toBeInTheDocument();
  });

  it('offers to regenerate recovery codes and to disable two-factor authentication when enrolled', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 7,
        codesAcknowledged: true,
      })
    );
    const { user } = renderSection();

    const regenerateButton = await screen.findByRole('button', {
      name: 'Generate new recovery codes',
    });
    const disableButton = screen.getByRole('button', {
      name: 'Disable two-factor authentication',
    });

    await user.click(regenerateButton);
    expect(
      await screen.findByRole('dialog', { name: 'Generate new recovery codes' })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(disableButton);
    expect(
      await screen.findByRole('alertdialog', { name: 'Disable two-factor authentication' })
    ).toBeInTheDocument();
  });

  it('lists new security events when enrolled and marks them all as seen', async () => {
    const notices: MfaRecentEvent[] = [
      {
        id: 1,
        type: 'challenge_failed',
        metadata: {},
        createdAt: '2026-09-01T10:00:00.000Z',
        seenAt: null,
        isNew: true,
        canMarkSeen: true,
      },
      {
        id: 2,
        type: 'recovery_code_used',
        metadata: {},
        createdAt: '2026-09-01T11:00:00.000Z',
        seenAt: null,
        isNew: true,
        canMarkSeen: true,
      },
    ];
    let seenBody: unknown;
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 7,
        codesAcknowledged: true,
      }),
      http.get('/admin/mfa/events', () => HttpResponse.json({ data: notices })),
      http.post('/admin/mfa/notices/seen', async ({ request }) => {
        seenBody = await request.json();
        return new HttpResponse(null, { status: 204 });
      })
    );
    const { user } = renderSection();

    expect(
      await screen.findByRole('heading', { name: 'Recent security events' })
    ).toBeInTheDocument();
    expect(screen.getByText(expectFormattedNotice(notices[0]))).toBeInTheDocument();
    expect(screen.getByText(expectFormattedNotice(notices[1]))).toBeInTheDocument();
    expect(screen.getAllByText('New')).toHaveLength(2);

    // The action lives in the block header, beside the title.
    const header = screen.getByRole('group', { name: 'Recent security events' });
    expect(within(header).getByRole('button', { name: 'Mark all as seen' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mark all as seen' }));
    await waitFor(() => expect(seenBody).toEqual({}));
  });

  /**
   * Round-3 bug: after a recovery-code login, and after adding a passkey, neither event showed in
   * "Recent security events", because the list read the notices feed, which leaves out what the
   * caller's own login did. The list now reads the account's history; such rows are listed but
   * not new, so there is nothing for "Mark all as seen" to clear.
   */
  it('lists the events this login caused, without offering to mark them seen', async () => {
    const events: MfaRecentEvent[] = [
      {
        id: 3,
        type: 'passkey_registered',
        metadata: { deviceName: 'YubiKey' },
        createdAt: '2026-09-01T12:00:00.000Z',
        seenAt: null,
        isNew: false,
        canMarkSeen: false,
      },
      {
        id: 2,
        type: 'recovery_code_used',
        metadata: {},
        createdAt: '2026-09-01T11:00:00.000Z',
        seenAt: null,
        isNew: false,
        canMarkSeen: false,
      },
    ];
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 9,
        codesAcknowledged: true,
      }),
      http.get('/admin/mfa/events', () => HttpResponse.json({ data: events })),
      http.get('/admin/mfa/notices', () => HttpResponse.json({ data: [] }))
    );
    renderSection();

    expect(await screen.findByText(expectFormattedNotice(events[0]))).toBeInTheDocument();
    expect(screen.getByText(expectFormattedNotice(events[1]))).toBeInTheDocument();
    expect(screen.queryByText('New')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as seen' })).not.toBeInTheDocument();
  });

  /**
   * A login cannot clear events from before it began while an older login is live, so such an
   * event is new to it (the notice announces it) but "Mark all as seen" would clear nothing.
   */
  it('shows New but no Mark all as seen when nothing can be cleared from this login', async () => {
    const notice: MfaRecentEvent = {
      id: 1,
      type: 'challenge_failed',
      metadata: {},
      createdAt: '2026-09-01T10:00:00.000Z',
      seenAt: null,
      isNew: true,
      canMarkSeen: false,
    };
    server.use(
      status({ enabled: true, enabledAt: '2026-09-01T10:14:00.000Z', codesAcknowledged: true }),
      http.get('/admin/mfa/events', () => HttpResponse.json({ data: [notice] }))
    );
    renderSection();

    expect(await screen.findByText(expectFormattedNotice(notice))).toBeInTheDocument();
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as seen' })).not.toBeInTheDocument();
  });

  it('says so when marking the events as seen fails, instead of looking broken', async () => {
    const notice: MfaRecentEvent = {
      id: 1,
      type: 'challenge_failed',
      metadata: {},
      createdAt: '2026-09-01T10:00:00.000Z',
      seenAt: null,
      isNew: true,
      canMarkSeen: true,
    };
    server.use(
      status({ enabled: true, enabledAt: '2026-09-01T10:14:00.000Z', codesAcknowledged: true }),
      http.get('/admin/mfa/events', () => HttpResponse.json({ data: [notice] })),
      http.post('/admin/mfa/notices/seen', () =>
        HttpResponse.json(
          { error: { status: 500, name: 'InternalServerError', message: 'boom', details: {} } },
          { status: 500 }
        )
      )
    );
    const { user } = renderSection();

    await user.click(await screen.findByRole('button', { name: 'Mark all as seen' }));

    expect(await screen.findByText('boom')).toBeInTheDocument();
  });

  /**
   * `disabled` and `reset` events are recorded exactly when the user stops being enrolled, so
   * gating the list on `status.enabled` hid it in precisely the case it exists for -- after a
   * self-disable or a CLI-driven reset, the section showed only "Not set up" with no way to see
   * why, and "Mark all as seen" was unreachable.
   */
  it('lists security events even when not currently enrolled (e.g. after a reset)', async () => {
    const notice: MfaRecentEvent = {
      id: 1,
      type: 'reset',
      metadata: {},
      createdAt: '2026-09-01T10:00:00.000Z',
      seenAt: null,
      isNew: true,
      canMarkSeen: true,
    };
    let seenBody: unknown;
    server.use(
      status(),
      http.get('/admin/mfa/events', () => HttpResponse.json({ data: [notice] })),
      http.post('/admin/mfa/notices/seen', async ({ request }) => {
        seenBody = await request.json();
        return new HttpResponse(null, { status: 204 });
      })
    );
    const { user } = renderSection();

    await screen.findByText('Not set up');
    expect(
      await screen.findByRole('heading', { name: 'Recent security events' })
    ).toBeInTheDocument();
    expect(screen.getByText(expectFormattedNotice(notice))).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark all as seen' }));
    await waitFor(() => expect(seenBody).toEqual({}));
  });

  it('offers Replace authenticator to an enrolled user who is not required, alongside Disable', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
        required: false,
      })
    );
    renderSection();

    expect(
      await screen.findByRole('button', { name: 'Replace authenticator' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Disable two-factor authentication' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate new recovery codes' })).toBeInTheDocument();
  });

  it('hides Disable and says why while the account is required', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
        required: true,
      })
    );
    renderSection();

    expect(
      await screen.findByRole('button', { name: 'Replace authenticator' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Disable two-factor authentication' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Two-factor authentication is required for your account and cannot be disabled.'
      )
    ).toBeInTheDocument();
  });

  it('states the requirement and the deadline for a required user who has not enrolled', async () => {
    server.use(status({ required: true, graceUntil: '2026-09-11T14:30:00.000Z' }));
    renderSection();

    expect(
      await screen.findByText(/Required for your account\. Set it up before .*2026/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Set up two-factor authentication' })
    ).toBeInTheDocument();
  });

  it('states the requirement without a deadline when no grace period is stamped yet', async () => {
    server.use(status({ required: true, graceUntil: null }));
    renderSection();

    expect(await screen.findByText('Required for your account.')).toBeInTheDocument();
  });

  it('opens the enrol dialog in replace mode from the Replace authenticator button', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
      })
    );
    const { user } = renderSection();

    await user.click(await screen.findByRole('button', { name: 'Replace authenticator' }));

    expect(screen.getByRole('dialog', { name: 'Replace authenticator' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Authentication code*')).toBeInTheDocument();
  });

  it('lists trusted devices when enrolled and the organisation offers trust', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
        trustedDevicesEnabled: true,
      }),
      http.get('/admin/mfa/trusted-devices', () => HttpResponse.json({ data: [] }))
    );
    renderSection();

    expect(await screen.findByRole('heading', { name: 'Trusted devices' })).toBeInTheDocument();
  });

  it('hides the trusted devices block when the organisation does not offer trust', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
        trustedDevicesEnabled: false,
      })
    );
    renderSection();

    expect(await screen.findByText(/^Enabled/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Trusted devices' })).not.toBeInTheDocument();
  });

  it('lists passkeys when enrolled and the organisation allows them', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
        passkeysEnabled: true,
      }),
      http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: [] }))
    );
    renderSection();

    expect(await screen.findByRole('heading', { name: 'Passkeys' })).toBeInTheDocument();
  });

  it('hides the passkeys block for an UNENROLLED account even when the organisation allows them', async () => {
    // The other half of the gate. A passkey is never an account's first factor, so an account
    // with no factor at all must not be offered a way to add one. Without this case, dropping `status.enabled` from the gate
    // passes every other test in this file -- the same blind spot trusted devices left on
    // `trustedDevicesEnabled`.
    server.use(
      status({
        enabled: false,
        enabledAt: null,
        recoveryCodesRemaining: 0,
        codesAcknowledged: false,
        passkeysEnabled: true,
      }),
      http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: [] }))
    );
    renderSection();

    expect(await screen.findByText('Not set up')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Passkeys' })).not.toBeInTheDocument();
  });

  it('hides the passkeys block when the organisation does not allow them', async () => {
    server.use(
      status({
        enabled: true,
        enabledAt: '2026-09-01T10:14:00.000Z',
        recoveryCodesRemaining: 10,
        codesAcknowledged: true,
        passkeysEnabled: false,
      })
    );
    renderSection();

    expect(await screen.findByText(/^Enabled/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Passkeys' })).not.toBeInTheDocument();
  });

  /** The server refuses to enrol an account with no local password (`MFA_NO_LOCAL_PASSWORD`). */
  it('explains instead of offering enrolment to an account that signs in only through SSO', async () => {
    server.use(status({ hasLocalPassword: false }));
    renderSection();

    expect(
      await screen.findByText(/You log in through single sign-on, so there is no password/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Set up two-factor authentication' })
    ).not.toBeInTheDocument();
  });

  describe('separate factors', () => {
    const ENROLLED = {
      enabled: true,
      enabledAt: '2026-09-01T10:14:00.000Z',
      recoveryCodesRemaining: 10,
      codesAcknowledged: true,
    };

    it('lists the factors the account holds', async () => {
      server.use(
        status({
          ...ENROLLED,
          passkeysEnabled: true,
          factors: { totp: { enabledAt: ENROLLED.enabledAt }, passkeys: 2, passkeysUsable: true },
        }),
        http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: [] }))
      );
      renderSection();

      expect(await screen.findByText('Authenticator app and 2 passkeys')).toBeInTheDocument();
    });

    it('offers to remove the app while usable passkeys remain', async () => {
      server.use(
        status({
          ...ENROLLED,
          required: true,
          passkeysEnabled: true,
          factors: { totp: { enabledAt: ENROLLED.enabledAt }, passkeys: 1, passkeysUsable: true },
        }),
        http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: [] }))
      );
      const { user } = renderSection();

      // Offered on a required account too: the passkey stays as its factor
      await user.click(await screen.findByRole('button', { name: 'Remove authenticator app' }));

      expect(
        screen.getByText(/You will log in with a passkey instead of a code/)
      ).toBeInTheDocument();
    });

    it('does not offer to remove the app when the passkeys cannot be used', async () => {
      server.use(
        status({
          ...ENROLLED,
          passkeysEnabled: false,
          factors: { totp: { enabledAt: ENROLLED.enabledAt }, passkeys: 2, passkeysUsable: false },
        })
      );
      renderSection();

      expect(await screen.findByText(/^Enabled/)).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Remove authenticator app' })
      ).not.toBeInTheDocument();
      // The passkeys are kept, and the page says so
      expect(
        screen.getByText(/Passkeys are turned off for your organisation\. Your 2 passkeys are kept/)
      ).toBeInTheDocument();
    });

    it('offers a passkey-only account to set up an app instead of replacing one', async () => {
      server.use(
        status({
          ...ENROLLED,
          passkeysEnabled: true,
          factors: { totp: null, passkeys: 1, passkeysUsable: true },
          reauthMethods: ['recovery'],
        }),
        http.get('/admin/mfa/passkeys', () => HttpResponse.json({ data: [] }))
      );
      const { user } = renderSection();

      expect(await screen.findByText('1 passkey')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Replace authenticator' })
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Set up authenticator app' }));

      // Enrolled, so the step-up asks for a factor: here a recovery code is the only one it can have
      expect(screen.getByRole('dialog', { name: 'Set up authenticator app' })).toBeInTheDocument();
      expect(await screen.findByLabelText('Authentication code*')).toBeInTheDocument();
      expect(screen.getByText('An unused recovery code.')).toBeInTheDocument();
    });

    it('warns a passkey-only account whose passkeys are turned off', async () => {
      server.use(
        status({
          ...ENROLLED,
          passkeysEnabled: false,
          factors: { totp: null, passkeys: 1, passkeysUsable: false },
        })
      );
      renderSection();

      expect(await screen.findByText('Set up an authenticator app')).toBeInTheDocument();
      expect(screen.getByText(/you can log in only with a recovery code/)).toBeInTheDocument();
    });
  });
});
