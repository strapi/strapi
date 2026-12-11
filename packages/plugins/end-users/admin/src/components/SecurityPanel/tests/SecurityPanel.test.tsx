import { render as renderAdmin } from '@strapi/admin/strapi-admin/test';
import { fireEvent, within } from '@testing-library/react';
import { screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { SecurityPanel } from '../SecurityPanel';

import type { UserSecurity } from '../../../../../shared/contracts/user-security';
import type { SecurityPanelProps } from '../SecurityPanel';

const USER = 'plugin::end-users.user';

const UPDATE = { action: 'plugin::content-manager.explorer.update', subject: USER };
const READ = { action: 'plugin::content-manager.explorer.read', subject: USER };
const MANAGE = { action: 'plugin::end-users.security.manage', subject: null };

const SECURITY: UserSecurity = {
  accounts: [
    { id: 'a1', providerId: 'credential' },
    { id: 'a2', providerId: 'github' },
  ],
  twoFactor: true,
  passkeys: 0,
  sessions: [
    {
      id: 's1',
      createdAt: '2026-11-01T09:00:00.000Z',
      expiresAt: '2026-11-08T09:00:00.000Z',
      ipAddress: '10.0.0.1',
      userAgent: 'Firefox',
    },
    {
      id: 's2',
      createdAt: '2026-11-02T09:00:00.000Z',
      expiresAt: '2026-11-09T09:00:00.000Z',
      ipAddress: '10.0.0.2',
      userAgent: 'Safari',
    },
  ],
  status: { banned: false, banReason: null, banExpires: null, lockedUntil: null },
};

const serve = (security: UserSecurity = SECURITY) => {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];

  const record =
    (method: string) =>
    async ({ request }: { request: Request }) => {
      const text = await request.text();

      calls.push({
        method,
        path: new URL(request.url).pathname,
        ...(text && { body: JSON.parse(text) }),
      });

      return HttpResponse.json({ data: { ok: true } });
    };

  server.use(
    http.get('/end-users/users/u1/security', () => HttpResponse.json({ data: security })),
    http.get(/\/content-manager\/collection-types\/plugin::end-users\.profile/, () =>
      HttpResponse.json({ results: [{ documentId: 'prof1' }] })
    ),
    http.delete('/end-users/users/u1/sessions/:sessionId', record('DELETE')),
    http.delete('/end-users/users/u1/sessions', record('DELETE')),
    http.delete('/end-users/users/u1/accounts/:accountId', record('DELETE')),
    http.post('/end-users/users/u1/ban', record('POST')),
    http.post('/end-users/users/u1/two-factor/reset', record('POST')),
    http.post('/end-users/users/u1/unban', record('POST')),
    http.post('/end-users/users/u1/unlock', record('POST')),
    http.post('/end-users/users/u1/send-password-reset', record('POST')),
    http.post('/end-users/users/u1/send-verification', record('POST'))
  );

  return calls;
};

/** The panel is a description for the Content Manager to place: the test places its content */
const Panel = (props: SecurityPanelProps) => {
  const panel = SecurityPanel(props);

  return panel ? (
    <section>
      <h2>{panel.title}</h2>
      {panel.content}
    </section>
  ) : null;
};

const SAVED = {
  model: USER,
  documentId: 'u1',
  document: { documentId: 'u1', email: 'jane@example.com' },
};

const openMenu = async (user: ReturnType<typeof renderPanel>['user']) =>
  user.click(await screen.findByRole('button', { name: 'More actions for this user' }));

const renderPanel = (props: SecurityPanelProps = SAVED) =>
  renderAdmin(<Panel {...props} />, { providerOptions: { permissions: [READ, UPDATE, MANAGE] } });

describe('SecurityPanel', () => {
  it('renders only for the end-user type', async () => {
    serve();

    const other = renderPanel({ ...SAVED, model: 'api::article.article' });

    expect(screen.queryByRole('heading', { name: 'Security' })).not.toBeInTheDocument();
    other.unmount();

    // A user that is not saved yet has no security to show
    const unsaved = renderPanel({ model: USER });

    expect(screen.queryByRole('heading', { name: 'Security' })).not.toBeInTheDocument();
    unsaved.unmount();

    renderPanel();

    expect(await screen.findByRole('heading', { name: 'Security' })).toBeInTheDocument();
    expect(await screen.findByText('2 active')).toBeInTheDocument();
    expect(screen.getByText('2 sign-in methods')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('keeps Open profile and the permissions in the menu', async () => {
    serve();
    const { user } = renderPanel();

    await screen.findByText('2 active');
    await openMenu(user);

    expect(
      await screen.findByRole('menuitem', { name: 'Send password reset email' })
    ).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'See what this user can access' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Open profile' })).toBeVisible();
    // Ban is a row's own action while the user is active, and only the menu's when they are locked
    expect(screen.queryByRole('menuitem', { name: 'Ban user' })).not.toBeInTheDocument();
  });

  it('signs out one session and all sessions after confirmation', async () => {
    const calls = serve();
    const { user } = renderPanel();

    await screen.findByText('2 active');
    await user.click(screen.getByRole('button', { name: 'Manage' }));

    const modal = await screen.findByRole('dialog', { name: 'Sessions' });

    expect(within(modal).getByText('This user has 2 active sessions.')).toBeInTheDocument();

    const [first] = await within(modal).findAllByRole('button', { name: 'Sign out' });

    await user.click(first);
    expect(await screen.findByText('Sign out this session?')).toBeInTheDocument();
    expect(screen.getByText('The user will be signed out on this device.')).toBeInTheDocument();

    // Asking is not signing out: nothing is sent before the answer
    expect(calls).toHaveLength(0);

    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sign out' })
    );

    // Newest first: the second session was signed in last
    await waitFor(() =>
      expect(calls).toEqual([{ method: 'DELETE', path: '/end-users/users/u1/sessions/s2' }])
    );
    expect(modal).toBeInTheDocument();

    await user.click(within(modal).getByRole('button', { name: 'Sign out all' }));
    expect(
      await screen.findByText('The user will be signed out on all 2 devices.')
    ).toBeInTheDocument();

    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sign out all' })
    );

    await waitFor(() =>
      expect(calls).toEqual([
        { method: 'DELETE', path: '/end-users/users/u1/sessions/s2' },
        { method: 'DELETE', path: '/end-users/users/u1/sessions' },
      ])
    );
    // The confirmation and the Sessions dialog both close
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Sessions' })).not.toBeInTheDocument()
    );
  });

  it('writes dates as "December 10, 2026 - 18:30 CET" in the sessions list', async () => {
    serve();
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Manage' }));

    const modal = await screen.findByRole('dialog', { name: 'Sessions' });

    expect(within(modal).getAllByText(/^November \d+, 2026 - \d\d:\d\d /)).toHaveLength(4);
    expect(within(modal).getByText('Firefox')).toBeInTheDocument();
    expect(within(modal).getByText('10.0.0.1')).toBeInTheDocument();
  });

  it('hides Unlink for the last account', async () => {
    serve({ ...SECURITY, accounts: [{ id: 'a1', providerId: 'credential' }] });
    renderPanel();

    expect(await screen.findByText('Email and password')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Unlink/ })).not.toBeInTheDocument();
  });

  it('counts a passkey as a method that is listed but never unlinked', async () => {
    serve({ ...SECURITY, passkeys: 1 });
    renderPanel();

    expect(await screen.findByText('3 sign-in methods')).toBeInTheDocument();
    expect(screen.getByText('1 passkey')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Unlink/ })).toHaveLength(2);
  });

  it('unlinks one of several accounts after confirmation', async () => {
    const calls = serve();
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Unlink github' }));

    expect(await screen.findByText('Unlink github?')).toBeInTheDocument();
    expect(
      screen.getByText('This user will no longer be able to sign in with github.')
    ).toBeInTheDocument();

    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Unlink' })
    );

    await waitFor(() =>
      expect(calls).toEqual([{ method: 'DELETE', path: '/end-users/users/u1/accounts/a2' }])
    );
  });

  it('asks before closing the ban dialog with a reason that is not sent', async () => {
    const calls = serve();
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Ban' }));
    await user.type(await screen.findByRole('textbox', { name: 'Reason (optional)' }), 'Spam');
    await user.keyboard('{Escape}');

    expect(await screen.findByText(/You have unsaved changes/)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('bans with a reason and an expiry', async () => {
    const calls = serve();
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Ban' }));

    const modal = await screen.findByRole('dialog', { name: 'Ban user' });

    await user.type(await screen.findByRole('textbox', { name: 'Reason (optional)' }), 'Spam');
    await user.click(screen.getByRole('combobox', { name: 'Ban duration' }));

    // The designed options, in order
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'Indefinitely',
      '1 day',
      '7 days',
      '30 days',
      'Custom',
    ]);

    await user.click(screen.getByRole('option', { name: '7 days' }));

    const before = Date.now();

    const confirmBan = within(modal).getByRole('button', { name: 'Ban user' });

    // A submit button inside the form of the fields, so that Enter in the reason bans
    expect(confirmBan).toHaveAttribute('type', 'submit');
    // eslint-disable-next-line testing-library/no-node-access
    expect(confirmBan.closest('form')).not.toBeNull();
    fireEvent.click(confirmBan);

    await waitFor(() => expect(calls).toHaveLength(1));

    const { path, body } = calls[0] as unknown as {
      path: string;
      body: { reason: string; expiresAt: string };
    };
    const expires = new Date(body.expiresAt).getTime();

    expect(path).toBe('/end-users/users/u1/ban');
    expect(body.reason).toBe('Spam');
    expect(expires - before).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60_000);
    expect(expires - before).toBeLessThan(7 * 24 * 60 * 60 * 1000 + 60_000);
    await waitFor(() => expect(modal).not.toBeInTheDocument());
  });

  it('asks for a date when the ban is Custom, and sends nothing without one', async () => {
    const calls = serve();
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Ban' }));

    const modal = await screen.findByRole('dialog', { name: 'Ban user' });

    expect(within(modal).queryByText('Ban ends on')).not.toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Ban duration' }));
    await user.click(await screen.findByRole('option', { name: 'Custom' }));

    expect(await within(modal).findByText('Ban ends on')).toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: 'Ban user' }));

    expect(
      await within(modal).findByText('Choose a date and time in the future.')
    ).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('shows who is banned and offers Unban after a question', async () => {
    const calls = serve({
      ...SECURITY,
      status: {
        banned: true,
        banReason: 'Spam',
        banExpires: null,
        lockedUntil: null,
      },
    });
    const { user } = renderPanel();

    expect(await screen.findByText('Banned')).toBeInTheDocument();
    expect(screen.getByText('Indefinitely')).toBeInTheDocument();
    expect(screen.getByText('Reason: Spam')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ban' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Unban' }));
    expect(await screen.findByText('Unban this user?')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Unban user' }));

    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', path: '/end-users/users/u1/unban' }])
    );
  });

  it('writes the end of a ban in the designed format', async () => {
    serve({
      ...SECURITY,
      status: {
        banned: true,
        banReason: null,
        banExpires: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
        lockedUntil: null,
      },
    });
    renderPanel();

    expect(
      await screen.findByText(/^Until [A-Z][a-z]+ \d+, \d{4} - \d\d:\d\d /)
    ).toBeInTheDocument();
  });

  it('unlocks straight away, and Ban stays in the menu while the user is locked', async () => {
    const calls = serve({
      ...SECURITY,
      status: {
        banned: false,
        banReason: null,
        banExpires: null,
        lockedUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      },
    });
    const { user } = renderPanel();

    expect(await screen.findByText('Locked')).toBeInTheDocument();
    expect(screen.getByText('Too many failed sign-in attempts.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ban' })).not.toBeInTheDocument();

    await openMenu(user);
    expect(await screen.findByRole('menuitem', { name: 'Ban user' })).toBeVisible();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Unlock' }));

    // No question first
    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', path: '/end-users/users/u1/unlock' }])
    );
  });

  it('says why when an unlock fails and the server gave no reason', async () => {
    serve({
      ...SECURITY,
      status: {
        banned: false,
        banReason: null,
        banExpires: null,
        lockedUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      },
    });
    server.use(
      http.post('/end-users/users/u1/unlock', () =>
        HttpResponse.json(
          { error: { status: 500, name: 'Error', message: 'boom' } },
          { status: 500 }
        )
      )
    );
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Unlock' }));

    expect(
      await screen.findByText('The user could not be unlocked. Try again.')
    ).toBeInTheDocument();
  });

  it("shows the server's own words when it refuses a change", async () => {
    serve();
    server.use(
      http.post('/end-users/users/u1/two-factor/reset', () =>
        HttpResponse.json(
          { error: { status: 400, name: 'ApplicationError', message: 'Two-factor is not on.' } },
          { status: 400 }
        )
      )
    );
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Reset two-factor' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Reset' })
    );

    expect(await screen.findByText('Two-factor is not on.')).toBeInTheDocument();
  });

  it("asks before sending a password reset email, to the user's address", async () => {
    const calls = serve();
    const { user } = renderPanel();

    await screen.findByText('2 active');
    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'Send password reset email' }));

    expect(await screen.findByText('Send a password reset email?')).toBeInTheDocument();
    expect(
      screen.getByText('A password reset link will be sent to jane@example.com.')
    ).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Send email' }));

    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', path: '/end-users/users/u1/send-password-reset' }])
    );
    expect(await screen.findByText('Password reset email sent.')).toBeInTheDocument();
  });

  it('says so when the password reset email could not be sent', async () => {
    serve();
    server.use(
      http.post('/end-users/users/u1/send-password-reset', () =>
        HttpResponse.json(
          { error: { status: 500, name: 'Error', message: 'smtp' } },
          { status: 500 }
        )
      )
    );
    const { user } = renderPanel();

    await screen.findByText('2 active');
    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'Send password reset email' }));
    await user.click(await screen.findByRole('button', { name: 'Send email' }));

    expect(
      await screen.findByText(
        'The password reset email could not be sent. Check the email provider settings and try again.'
      )
    ).toBeInTheDocument();
  });

  it('shows a verified email without a resend, and resends an unverified one at once', async () => {
    const calls = serve();
    const verified = renderPanel({ ...SAVED, document: { documentId: 'u1', emailVerified: true } });

    expect(await screen.findByText('Verified')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Resend verification email' })
    ).not.toBeInTheDocument();
    verified.unmount();

    const { user } = renderPanel();

    expect(await screen.findByText('Not verified')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resend verification email' }));

    await waitFor(() =>
      expect(calls).toEqual([{ method: 'POST', path: '/end-users/users/u1/send-verification' }])
    );
    expect(await screen.findByText('Verification email sent.')).toBeInTheDocument();
  });

  it('disables the password reset for a banned user, with the reason, and leaves the other email alone', async () => {
    const calls = serve({
      ...SECURITY,
      status: { banned: true, banReason: 'Spam', banExpires: null, lockedUntil: null },
    });
    const { user } = renderPanel();

    await screen.findByText('Banned');

    // The menu hides the rest of the page while it is open
    expect(screen.getByRole('button', { name: 'Resend verification email' })).toBeEnabled();

    await openMenu(user);

    const reset = await screen.findByRole('menuitem', { name: 'Send password reset email' });

    expect(reset).toHaveAttribute('aria-disabled', 'true');

    await user.click(reset);

    expect(calls).toEqual([]);
  });

  it('offers the password reset to a user whose ban has run out, and to one who is not banned', async () => {
    serve({
      ...SECURITY,
      status: {
        banned: true,
        banReason: 'Spam',
        banExpires: new Date(Date.now() - 60_000).toISOString(),
        lockedUntil: null,
      },
    });
    const ended = renderPanel();

    expect(await screen.findByText('Active')).toBeInTheDocument();
    await openMenu(ended.user);
    expect(
      await screen.findByRole('menuitem', { name: 'Send password reset email' })
    ).not.toHaveAttribute('aria-disabled', 'true');
    ended.unmount();

    serve();
    const active = renderPanel();

    await screen.findByText('2 active');
    await openMenu(active.user);
    expect(
      await screen.findByRole('menuitem', { name: 'Send password reset email' })
    ).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('shows a long ban reason in three lines with Show more', async () => {
    serve({
      ...SECURITY,
      status: { banned: true, banReason: 'x'.repeat(400), banExpires: null, lockedUntil: null },
    });

    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      value: 120,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 60 });

    try {
      const { user } = renderPanel();

      await user.click(await screen.findByRole('button', { name: 'Show more' }));
      expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
    } finally {
      if (original) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', original);
      }
      Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    }
  });

  it('is read-only without explorer.update: the sessions open to look at, and the menu keeps two items', async () => {
    serve();
    const { user } = renderAdmin(<Panel {...SAVED} />, {
      providerOptions: { permissions: [READ] },
    });

    expect(await screen.findByText('2 active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument();

    for (const name of [
      /^Unlink/,
      'Reset two-factor',
      'Ban',
      'Unban',
      'Unlock',
      'Resend verification email',
    ]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }

    await openMenu(user);
    expect(
      await screen.findByRole('menuitem', { name: 'See what this user can access' })
    ).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Open profile' })).toBeVisible();
    expect(
      screen.queryByRole('menuitem', { name: 'Send password reset email' })
    ).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'View' }));

    const modal = await screen.findByRole('dialog', { name: 'Sessions' });

    expect(within(modal).queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(within(modal).queryByRole('button', { name: 'Sign out all' })).not.toBeInTheDocument();
  });

  it('hides actions without the security.manage action, even with explorer.update', async () => {
    serve();
    renderAdmin(<Panel {...SAVED} />, { providerOptions: { permissions: [READ, UPDATE] } });

    expect(await screen.findByText('2 active')).toBeInTheDocument();
    expect(
      screen.getByText(/needs the permission to manage the Security panel of end users/)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument();

    for (const name of [/^Unlink/, 'Reset two-factor', 'Ban', 'Resend verification email']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('falls back to read-only when an action is forbidden', async () => {
    serve();
    server.use(
      http.post('/end-users/users/u1/two-factor/reset', () =>
        HttpResponse.json(
          { error: { status: 403, name: 'ForbiddenError', message: 'Forbidden' } },
          { status: 403 }
        )
      )
    );
    const { user } = renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Reset two-factor' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Reset' })
    );

    expect(await screen.findByText(/limited to some fields/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset two-factor' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ban' })).not.toBeInTheDocument();
  });

  it('says so when the read is forbidden', async () => {
    server.use(
      http.get('/end-users/users/u1/security', () =>
        HttpResponse.json(
          { error: { status: 403, name: 'ForbiddenError', message: 'Forbidden' } },
          { status: 403 }
        )
      )
    );
    renderPanel();

    expect(await screen.findByText(/cannot see their security/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
  });
});
