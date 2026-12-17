import { within } from '@testing-library/react';
import { fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { createTeamsFormFields, teamsFieldMounted } from '../../../../../../tests/formFields';
import { mockStepUp } from '../../../../../components/StepUp/tests/stepUpHandlers';
import { EditPage } from '../EditPage';

describe('Users | EditPage', () => {
  it('should render', async () => {
    const { user } = render(<EditPage />, {
      initialEntries: ['/settings/users/1'],
    });

    await waitFor(() => expect(screen.queryByText('Loading content.')).not.toBeInTheDocument());

    await screen.findByRole('heading', { name: 'Edit John Doe' });

    expect(screen.getByRole('heading', { name: 'Details' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /User's role/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    expect(screen.getByRole('textbox', { name: 'First name' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Last name' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Email' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Username' })).toBeInTheDocument();

    expect(screen.getByRole('checkbox', { name: 'Active' })).toBeInTheDocument();

    expect(screen.getByRole('combobox', { name: "User's roles" })).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: "User's roles" }));

    await screen.findByRole('option', { name: 'Editor' });
  });

  it('shows an error page instead of the form when the user cannot be loaded', async () => {
    server.use(
      http.get('/admin/users/1', () =>
        HttpResponse.json(
          {
            data: null,
            error: { status: 404, name: 'NotFoundError', message: 'User does not exist' },
          },
          { status: 404 }
        )
      )
    );

    teamsFieldMounted.mockClear();
    render(<EditPage />, {
      initialEntries: ['/settings/users/1'],
      providerOptions: { formFields: createTeamsFormFields('user') },
    });

    expect(
      await screen.findByText('Whoops! Something went wrong. Please, try again.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'First name' })).not.toBeInTheDocument();
    // A plugin field never mounts without the user it edits
    expect(teamsFieldMounted).not.toHaveBeenCalled();
  });

  it('lets a plugin replace the roles field and sends its values with the user', async () => {
    const bodies: unknown[] = [];

    server.use(
      http.get('/admin/users/1', () =>
        HttpResponse.json({
          data: {
            id: 1,
            firstname: 'John',
            lastname: 'Doe',
            email: 'john@doe.com',
            isActive: true,
            roles: [{ id: 1, code: 'strapi-editor', name: 'Editor' }],
          },
        })
      ),
      http.put('/admin/users/1', async ({ request }) => {
        bodies.push(await request.json());

        return HttpResponse.json({ data: { id: 1 } });
      })
    );

    teamsFieldMounted.mockClear();
    const { user } = render(<EditPage />, {
      initialEntries: ['/settings/users/1'],
      providerOptions: {
        formFields: createTeamsFormFields('user', { replaces: ['roles'] }),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Teams of 1: null' }));

    expect(screen.queryByRole('combobox', { name: "User's roles" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        expect.objectContaining({ roles: [], plugins: { teams: { teams: ['blue'] } } }),
      ])
    );
    // After the save, the field remounts with no value, to load its saved values again
    expect(await screen.findByRole('button', { name: 'Teams of 1: null' })).toBeInTheDocument();
    expect(teamsFieldMounted).toHaveBeenCalledTimes(2);
  });

  describe('two-factor panel', () => {
    const originalFuture = window.strapi.future;

    beforeEach(() => {
      window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };
      // The viewer has an authenticator app
      server.use(...mockStepUp().handlers);
    });

    afterEach(() => {
      window.strapi.future = originalFuture;
    });

    /** Unlock and removing passkeys lower another user's protection, so the dialog steps the
     * viewer up first, here with a code. */
    const confirmWithStepUp = async (
      user: ReturnType<typeof renderEdit>['user'],
      confirm: string
    ) => {
      const dialog = screen.getByRole('alertdialog');
      await user.type(await within(dialog).findByLabelText(/Authentication code/), '123456');
      await user.click(within(dialog).getByRole('button', { name: confirm }));
    };

    const userWith = (mfa: Record<string, string | null>) =>
      http.get('/admin/users/1', () =>
        HttpResponse.json({
          data: {
            id: 1,
            firstname: 'John',
            lastname: 'Doe',
            email: 'test@testing.com',
            roles: [{ id: 1, code: 'strapi-editor', name: 'Editor' }],
            ...mfa,
          },
        })
      );

    const renderEdit = () => render(<EditPage />, { initialEntries: ['/settings/users/1'] });

    it('renders nothing when the server did not append the enforcement state (feature off or no permission)', async () => {
      renderEdit();

      await screen.findByRole('heading', { name: 'Edit John Doe' });
      expect(
        screen.queryByRole('heading', { name: 'Two-factor authentication' })
      ).not.toBeInTheDocument();
    });

    it('shows Not set up', async () => {
      server.use(userWith({ mfaEnabledAt: null, mfaGraceUntil: null, mfaLockedAt: null }));
      renderEdit();

      await screen.findByRole('heading', { name: 'Two-factor authentication' });
      expect(screen.getByText('Not set up')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Unlock' })).not.toBeInTheDocument();
    });

    it('shows Enabled since a date', async () => {
      server.use(
        userWith({
          mfaEnabledAt: '2026-09-01T10:14:00.000Z',
          mfaGraceUntil: null,
          mfaLockedAt: null,
        })
      );
      renderEdit();

      expect(await screen.findByText(/^Enabled since .*2026/)).toBeInTheDocument();
    });

    it('shows the grace deadline with date and time', async () => {
      server.use(
        userWith({
          mfaEnabledAt: null,
          mfaGraceUntil: '2026-09-11T14:30:00.000Z',
          mfaLockedAt: null,
        })
      );
      renderEdit();

      expect(await screen.findByText('Not set up')).toBeInTheDocument();
      const line = await screen.findByText(/^Set up before/);
      expect(line).toHaveTextContent(/2026/);
      expect(line).toHaveTextContent(/\d{1,2}:\d{2}/);
    });

    it('shows the lock with the account status, not in the two-factor panel, and unlocks after confirmation', async () => {
      let unlocked = false;
      server.use(
        http.get('/admin/users/1', () =>
          HttpResponse.json({
            data: {
              id: 1,
              firstname: 'John',
              lastname: 'Doe',
              email: 'test@testing.com',
              roles: [{ id: 1, code: 'strapi-editor', name: 'Editor' }],
              mfaEnabledAt: null,
              mfaGraceUntil: unlocked ? null : '2026-09-01T14:30:00.000Z',
              mfaLockedAt: unlocked ? null : '2026-09-08T14:30:00.000Z',
            },
          })
        ),
        http.post('/admin/mfa/users/1/unlock', () => {
          unlocked = true;
          return new HttpResponse(null, { status: 204 });
        })
      );
      const { user } = renderEdit();

      expect(await screen.findByText(/^Locked for password login since/)).toBeInTheDocument();
      expect(screen.getByText(/Single sign-on logins are not affected/)).toBeInTheDocument();

      // One badge and one Unlock (getBy throws on duplicates), so the two-factor panel carries
      // neither; it only says Not set up and Required.
      expect(screen.getByText('Locked')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Unlock' })).toHaveLength(1);
      expect(screen.getByText('Not set up')).toBeInTheDocument();
      expect(screen.getByText('Required')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Unlock' }));
      expect(screen.getByRole('alertdialog', { name: 'Unlock this account?' })).toBeInTheDocument();
      await confirmWithStepUp(user, 'Unlock');

      expect(await screen.findByText('Account unlocked.')).toBeInTheDocument();
      expect(await screen.findByText('Required from next login')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Unlock' })).not.toBeInTheDocument();
    });

    it('shows the server message when the unlock is refused', async () => {
      server.use(
        userWith({
          mfaEnabledAt: null,
          mfaGraceUntil: '2026-09-01T14:30:00.000Z',
          mfaLockedAt: '2026-09-08T14:30:00.000Z',
        }),
        http.post('/admin/mfa/users/1/unlock', () =>
          HttpResponse.json(
            {
              error: {
                status: 400,
                name: 'BadRequestError',
                message: 'This account is not locked',
              },
            },
            { status: 400 }
          )
        )
      );
      const { user } = renderEdit();

      await user.click(await screen.findByRole('button', { name: 'Unlock' }));
      await confirmWithStepUp(user, 'Unlock');

      expect(await screen.findByText('This account is not locked')).toBeInTheDocument();
    });

    it('shows the lock without Unlock to a viewer who cannot update users', async () => {
      // A read-only viewer gets the lock alone from the server, not the two-factor state.
      server.use(userWith({ mfaLockedAt: '2026-09-08T14:30:00.000Z' }));
      render(<EditPage />, {
        initialEntries: ['/settings/users/1'],
        providerOptions: {
          permissions: (defaults) => defaults.filter((p) => p.action !== 'admin::users.update'),
        },
      });

      expect(await screen.findByText(/^Locked for password login since/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Unlock' })).not.toBeInTheDocument();
      // No two-factor panel without the update permission.
      expect(screen.queryByText('Not set up')).not.toBeInTheDocument();
    });

    const enrolled = () =>
      userWith({
        mfaEnabledAt: '2026-09-01T10:14:00.000Z',
        mfaGraceUntil: null,
        mfaLockedAt: null,
      });
    const DEVICE = {
      id: '3',
      deviceName: 'Chrome on macOS',
      createdAt: '2026-09-01T10:14:00.000Z',
      expiresAt: '2026-10-01T10:14:00.000Z',
      lastUsedAt: null,
    };

    it('shows the trusted device count for an enrolled user and revokes them after confirmation', async () => {
      let rows: unknown[] = [DEVICE, { ...DEVICE, id: '4' }];
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: rows })),
        http.delete('/admin/mfa/users/1/trusted-devices', () => {
          rows = [];
          return new HttpResponse(null, { status: 204 });
        })
      );
      const { user } = renderEdit();

      expect(await screen.findByText('2 trusted devices')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove trusted devices' }));
      expect(
        screen.getByRole('alertdialog', { name: "Remove this user's trusted devices?" })
      ).toBeInTheDocument();
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' })
      );

      expect(await screen.findByText('Trusted devices removed.')).toBeInTheDocument();
      expect(await screen.findByText('No trusted devices')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Remove trusted devices' })
      ).not.toBeInTheDocument();
    });

    it('uses the singular for one trusted device', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [DEVICE] }))
      );
      renderEdit();

      expect(await screen.findByText('1 trusted device')).toBeInTheDocument();
    });

    it('does not ask for trusted devices when the user is not enrolled', async () => {
      let called = false;
      server.use(
        userWith({ mfaEnabledAt: null, mfaGraceUntil: null, mfaLockedAt: null }),
        http.get('/admin/mfa/users/1/trusted-devices', () => {
          called = true;
          return HttpResponse.json({ data: [] });
        })
      );
      renderEdit();

      await screen.findByText('Not set up');
      expect(screen.queryByText(/trusted device/)).not.toBeInTheDocument();
      expect(called).toBe(false);
    });

    it('shows the count but no Remove button without the update permission', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [DEVICE] }))
      );
      render(<EditPage />, {
        initialEntries: ['/settings/users/1'],
        providerOptions: {
          permissions: (defaults) => defaults.filter((p) => p.action !== 'admin::users.update'),
        },
      });

      expect(await screen.findByText('1 trusted device')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Remove trusted devices' })
      ).not.toBeInTheDocument();
    });

    it('toasts the server message when the revocation is refused', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [DEVICE] })),
        http.delete('/admin/mfa/users/1/trusted-devices', () =>
          HttpResponse.json(
            { error: { status: 404, name: 'NotFoundError', message: 'User does not exist' } },
            { status: 404 }
          )
        )
      );
      const { user } = renderEdit();

      await screen.findByText('1 trusted device');
      await user.click(screen.getByRole('button', { name: 'Remove trusted devices' }));
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' })
      );

      expect(await screen.findByText('User does not exist')).toBeInTheDocument();
    });

    it('shows the passkey count for an enrolled user and removes them after confirmation', async () => {
      let count = 2;
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/passkeys', () => HttpResponse.json({ data: { count } })),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [] })),
        http.post('/admin/mfa/users/1/passkeys/remove', () => {
          count = 0;
          return new HttpResponse(null, { status: 204 });
        })
      );
      const { user } = renderEdit();

      expect(await screen.findByText('2 passkeys')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove passkeys' }));
      expect(
        screen.getByRole('alertdialog', { name: "Remove this user's passkeys?" })
      ).toBeInTheDocument();
      await confirmWithStepUp(user, 'Remove');

      expect(await screen.findByText('Passkeys removed.')).toBeInTheDocument();
      expect(await screen.findByText('No passkeys')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Remove passkeys' })).not.toBeInTheDocument();
    });

    it('uses the singular for one passkey', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/passkeys', () => HttpResponse.json({ data: { count: 1 } })),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [] }))
      );
      renderEdit();

      expect(await screen.findByText('1 passkey')).toBeInTheDocument();
    });

    it('shows the count but no Remove button without the update permission', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/passkeys', () => HttpResponse.json({ data: { count: 1 } })),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [] }))
      );
      render(<EditPage />, {
        initialEntries: ['/settings/users/1'],
        providerOptions: {
          permissions: (defaults) => defaults.filter((p) => p.action !== 'admin::users.update'),
        },
      });

      expect(await screen.findByText('1 passkey')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Remove passkeys' })).not.toBeInTheDocument();
    });

    it('does not ask for passkeys when the user is not enrolled', async () => {
      let called = false;
      server.use(
        userWith({ mfaEnabledAt: null, mfaGraceUntil: null, mfaLockedAt: null }),
        http.get('/admin/mfa/users/1/passkeys', () => {
          called = true;
          return HttpResponse.json({ data: { count: 0 } });
        })
      );
      renderEdit();

      await screen.findByText('Not set up');
      expect(screen.queryByText(/passkey/)).not.toBeInTheDocument();
      expect(called).toBe(false);
    });

    it('hides the line rather than showing a false zero when the read fails', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/passkeys', () =>
          HttpResponse.json(
            { error: { status: 500, name: 'InternalServerError', message: 'boom', details: {} } },
            { status: 500 }
          )
        ),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [] }))
      );
      renderEdit();

      await screen.findByText(/^Enabled since/);
      await waitFor(() => expect(screen.queryByText('No passkeys')).not.toBeInTheDocument());
      expect(screen.queryByText(/passkey/)).not.toBeInTheDocument();
    });

    it('shows the server message when the removal is refused', async () => {
      server.use(
        enrolled(),
        http.get('/admin/mfa/users/1/passkeys', () => HttpResponse.json({ data: { count: 1 } })),
        http.get('/admin/mfa/users/1/trusted-devices', () => HttpResponse.json({ data: [] })),
        http.post('/admin/mfa/users/1/passkeys/remove', () =>
          HttpResponse.json(
            { error: { status: 404, name: 'NotFoundError', message: 'User does not exist' } },
            { status: 404 }
          )
        )
      );
      const { user } = renderEdit();

      await screen.findByText('1 passkey');
      await user.click(screen.getByRole('button', { name: 'Remove passkeys' }));
      await confirmWithStepUp(user, 'Remove');

      expect(await screen.findByText('User does not exist')).toBeInTheDocument();
      // A refused removal must leave the panel truthful: the count is unchanged and the action is
      // still offered, because nothing was deleted. Asserting only the toast would pass even if the
      // count had optimistically zeroed itself. The dialog stays open with the reason, so the panel
      // behind it is hidden from the accessibility tree.
      expect(screen.getByText('1 passkey')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Remove passkeys', hidden: true })
      ).toBeInTheDocument();
    });
  });

  describe("changing a user's email or password", () => {
    const storedUser = {
      id: 1,
      firstname: 'John',
      lastname: 'Doe',
      email: 'john@doe.com',
      isActive: true,
      roles: [{ id: 1, code: 'strapi-editor', name: 'Editor' }],
    };

    const setup = ({ hasLocalPassword = true }: { hasLocalPassword?: boolean } = {}) => {
      const bodies: Array<Record<string, unknown>> = [];

      server.use(
        http.get('/admin/users/1', () => HttpResponse.json({ data: storedUser })),
        http.get('/admin/users/me', () =>
          HttpResponse.json({
            data: { id: 7, email: 'me@example.com', firstname: 'Me', roles: [], hasLocalPassword },
          })
        ),
        http.put('/admin/users/1', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          bodies.push({ ...body, header: request.headers.get('X-Strapi-Reauth') });

          return HttpResponse.json({ data: { ...storedUser, ...body } });
        })
      );

      return bodies;
    };

    const changeEmail = async (user: ReturnType<typeof render>['user']) => {
      const email = await screen.findByRole('textbox', { name: 'Email' });
      // Replaced by selecting, not cleared: the form stores an emptied field as null.
      await user.tripleClick(email);
      await user.keyboard('new@doe.com');
    };

    const addAuthorRole = async (user: ReturnType<typeof render>['user']) => {
      await user.click(await screen.findByRole('combobox', { name: "User's roles" }));
      await user.click(await screen.findByRole('option', { name: 'Author' }));
      await user.keyboard('{Escape}');
    };

    const clickSave = async () => {
      const save = screen.getByRole('button', { name: 'Save' });
      await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'false'));
      fireEvent.click(save);
    };

    it('asks for your password before saving a new email', async () => {
      const bodies = setup();
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await changeEmail(user);
      await clickSave();

      expect(await screen.findByText('Confirm this change')).toBeInTheDocument();
      expect(bodies).toHaveLength(0);

      await user.type(screen.getByLabelText(/^your password/i), 'Secret123');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ email: 'new@doe.com', currentPassword: 'Secret123' });
      // Without two-factor authentication there is no step-up
      expect(bodies[0].header).toBeNull();
    });

    it('asks for your password before saving a new password', async () => {
      const bodies = setup();
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await user.type(await screen.findByLabelText(/^password$/i), 'NewPassword1');
      await user.type(screen.getByLabelText(/^password confirmation/i), 'NewPassword1');
      await clickSave();

      expect(await screen.findByText('Confirm this change')).toBeInTheDocument();

      await user.type(screen.getByLabelText(/^your password/i), 'Secret123');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ password: 'NewPassword1', currentPassword: 'Secret123' });
    });

    it('saves other fields without asking', async () => {
      const bodies = setup();
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      const firstname = await screen.findByRole('textbox', { name: 'First name' });
      await user.tripleClick(firstname);
      await user.keyboard('Jon');
      await clickSave();

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ email: 'john@doe.com', firstname: 'Jon' });
      expect(bodies[0]).not.toHaveProperty('currentPassword');
      expect(screen.queryByText('Confirm this change')).not.toBeInTheDocument();
    });

    it('saves a role change without asking while two-factor authentication is off', async () => {
      const bodies = setup();
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await addAuthorRole(user);
      await clickSave();

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ roles: ['1', '2'] });
      expect(bodies[0]).not.toHaveProperty('currentPassword');
      expect(screen.queryByText('Confirm this change')).not.toBeInTheDocument();
    });

    it('does not ask an admin who has no local password', async () => {
      const bodies = setup({ hasLocalPassword: false });
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await changeEmail(user);
      await clickSave();

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ email: 'new@doe.com' });
      expect(bodies[0]).not.toHaveProperty('currentPassword');
      expect(screen.queryByText('Confirm this change')).not.toBeInTheDocument();
    });

    it('keeps the dialog open and shows the error when your password is refused', async () => {
      const bodies: unknown[] = [];
      setup();
      server.use(
        http.put('/admin/users/1', async ({ request }) => {
          bodies.push(await request.json());

          return HttpResponse.json(
            {
              data: null,
              error: {
                status: 400,
                name: 'ValidationError',
                message: 'ValidationError',
                details: { currentPassword: ['Invalid credentials'] },
              },
            },
            { status: 400 }
          );
        })
      );
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await changeEmail(user);
      await clickSave();

      await user.type(await screen.findByLabelText(/^your password/i), 'Wrong123');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));

      expect(await screen.findByText('Invalid credentials')).toBeInTheDocument();
      expect(screen.getByText('Confirm this change')).toBeInTheDocument();
      // The dialog's submit sent one request; it did not also submit the user form
      expect(bodies).toHaveLength(1);
    });

    describe('with two-factor authentication on', () => {
      const originalFuture = window.strapi.future;

      beforeEach(() => {
        window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };
      });

      afterEach(() => {
        window.strapi.future = originalFuture;
      });

      it('asks an enrolled admin for their password and a step-up naming the user', async () => {
        const { handlers, record } = mockStepUp({ methods: ['totp', 'recovery'] });
        server.use(...handlers);
        const bodies = setup();
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await changeEmail(user);
        await clickSave();

        expect(await screen.findByText('Confirm this change')).toBeInTheDocument();
        await user.type(screen.getByLabelText(/^your password/i), 'Secret123');
        await user.type(await screen.findByLabelText(/authentication code/i), '123456');
        await user.click(screen.getByRole('button', { name: 'Confirm' }));

        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(record.bodies).toEqual([
          { action: 'users.credentials', subjectId: 1, method: 'totp', code: '123456' },
        ]);
        expect(bodies[0]).toMatchObject({
          email: 'new@doe.com',
          currentPassword: 'Secret123',
          header: 'step-up-token-1',
        });
      });

      it('asks an admin without a second factor for their password alone', async () => {
        const { handlers, record } = mockStepUp({ methods: ['password'] });
        server.use(...handlers);
        const bodies = setup();
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await changeEmail(user);
        await clickSave();

        await user.type(await screen.findByLabelText(/^your password/i), 'Secret123');
        expect(screen.queryByLabelText(/authentication code/i)).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Confirm' }));

        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(record.bodies).toHaveLength(0);
        expect(bodies[0]).toMatchObject({ currentPassword: 'Secret123', header: null });
      });

      it('steps a single sign-on admin up on a recent login, with no password', async () => {
        const { handlers, record } = mockStepUp({ methods: ['recent-login'] });
        server.use(...handlers);
        const bodies = setup({ hasLocalPassword: false });
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await changeEmail(user);
        await clickSave();

        expect(await screen.findByText(/You signed in a few minutes ago/)).toBeInTheDocument();
        expect(screen.queryByLabelText(/^your password/i)).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Confirm' }));

        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(record.bodies).toEqual([
          { action: 'users.credentials', subjectId: 1, method: 'recent-login' },
        ]);
        expect(bodies[0]).not.toHaveProperty('currentPassword');
        expect(bodies[0].header).toBe('step-up-token-1');
      });

      it('asks an enrolled admin for their password and a step-up before changing roles', async () => {
        const { handlers, record } = mockStepUp({ methods: ['totp', 'recovery'] });
        server.use(...handlers);
        const bodies = setup();
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await addAuthorRole(user);
        await clickSave();

        expect(await screen.findByText('Confirm this change')).toBeInTheDocument();
        expect(
          screen.getByText(
            "You are changing this user's roles, email or password. Enter your password to confirm."
          )
        ).toBeInTheDocument();
        expect(bodies).toHaveLength(0);
        await user.type(screen.getByLabelText(/^your password/i), 'Secret123');
        await user.type(await screen.findByLabelText(/authentication code/i), '123456');
        await user.click(screen.getByRole('button', { name: 'Confirm' }));

        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(record.bodies).toEqual([
          { action: 'users.credentials', subjectId: 1, method: 'totp', code: '123456' },
        ]);
        expect(bodies[0]).toMatchObject({
          roles: ['1', '2'],
          currentPassword: 'Secret123',
          header: 'step-up-token-1',
        });
      });

      it('steps a single sign-on admin up before changing roles', async () => {
        const { handlers, record } = mockStepUp({ methods: ['recent-login'] });
        server.use(...handlers);
        const bodies = setup({ hasLocalPassword: false });
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await addAuthorRole(user);
        await clickSave();

        expect(await screen.findByText(/You signed in a few minutes ago/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Confirm' }));

        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(record.bodies).toEqual([
          { action: 'users.credentials', subjectId: 1, method: 'recent-login' },
        ]);
        expect(bodies[0]).toMatchObject({ roles: ['1', '2'], header: 'step-up-token-1' });
      });

      it('keeps the dialog open for a new step-up when the server refuses the token', async () => {
        server.use(...mockStepUp({ methods: ['totp'] }).handlers);
        setup();
        server.use(
          http.put('/admin/users/1', () =>
            HttpResponse.json(
              {
                error: {
                  status: 403,
                  name: 'PolicyError',
                  message: 'Step-up expired',
                  details: { code: 'MFA_REAUTH_INVALID' },
                },
              },
              { status: 403 }
            )
          )
        );
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await changeEmail(user);
        await clickSave();

        await user.type(await screen.findByLabelText(/^your password/i), 'Secret123');
        await user.type(await screen.findByLabelText(/authentication code/i), '123456');
        await user.click(screen.getByRole('button', { name: 'Confirm' }));

        expect(
          await screen.findByText(/Your confirmation expired or was already used/)
        ).toBeInTheDocument();
        expect(screen.getByText('Confirm this change')).toBeInTheDocument();
        expect(screen.getByLabelText(/authentication code/i)).toHaveValue('');
      });
    });
  });

  describe('invitation link', () => {
    const pendingUser = {
      id: 1,
      firstname: 'John',
      lastname: 'Doe',
      email: 'john@doe.com',
      isActive: false,
      isRegistrationPending: true,
      roles: [{ id: 1, code: 'strapi-editor', name: 'Editor' }],
    };

    const setup = (user: object = pendingUser) => {
      const requests: Array<{ header: string | null }> = [];
      server.use(
        http.get('/admin/users/1', () => HttpResponse.json({ data: user })),
        http.post('/admin/users/1/registration-token', ({ request }) => {
          requests.push({ header: request.headers.get('X-Strapi-Reauth') });
          return HttpResponse.json({
            data: {
              registrationToken: 'fresh-token',
              registrationTokenExpiresAt: '2026-12-18T10:00:00.000Z',
            },
          });
        })
      );
      return requests;
    };

    it('offers a new link for a pending user and shows it once issued', async () => {
      const requests = setup();
      const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await user.click(await screen.findByRole('button', { name: 'Regenerate invitation link' }));

      // The link box, which shows the new link with a copy button
      expect(
        await screen.findByText('Copy and share this link to give access to this user')
      ).toBeInTheDocument();
      expect(requests).toEqual([{ header: null }]);
    });

    it('offers nothing for a user who has registered', async () => {
      setup({ ...pendingUser, isActive: true, isRegistrationPending: false });
      render(<EditPage />, { initialEntries: ['/settings/users/1'] });

      await screen.findByRole('heading', { name: 'Edit John Doe' });
      expect(
        screen.queryByRole('button', { name: 'Regenerate invitation link' })
      ).not.toBeInTheDocument();
    });

    describe('with two-factor authentication on', () => {
      const originalFuture = window.strapi.future;

      beforeEach(() => {
        window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };
      });

      afterEach(() => {
        window.strapi.future = originalFuture;
      });

      it('asks an enrolled admin for a step-up naming the user first', async () => {
        const { handlers, record } = mockStepUp({ methods: ['totp', 'recovery'] });
        server.use(...handlers);
        const requests = setup();
        const { user } = render(<EditPage />, { initialEntries: ['/settings/users/1'] });

        await user.click(await screen.findByRole('button', { name: 'Regenerate invitation link' }));
        await user.type(await screen.findByLabelText(/authentication code/i), '123456');
        const dialog = await screen.findByRole('alertdialog');
        await user.click(
          within(dialog).getByRole('button', { name: 'Regenerate invitation link' })
        );

        await waitFor(() => expect(requests).toHaveLength(1));
        expect(record.bodies).toEqual([
          { action: 'users.credentials', subjectId: 1, method: 'totp', code: '123456' },
        ]);
        expect(requests[0]).toEqual({ header: 'step-up-token-1' });
        // The link box, which shows the new link with a copy button
        expect(
          await screen.findByText('Copy and share this link to give access to this user')
        ).toBeInTheDocument();
      });
    });
  });
});
