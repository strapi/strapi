import { within } from '@testing-library/react';
import { fireEvent, render, waitFor, screen, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { mockStepUp } from '../../../../../../../admin/src/components/StepUp/tests/stepUpHandlers';
import { SingleSignOnPage } from '../SingleSignOnPage';

jest.mock('../../../../../../../admin/src/hooks/useRBAC', () => ({
  useRBAC: () => ({
    isLoading: false,
    allowedActions: {
      canRead: true,
      canUpdate: true,
    },
  }),
}));

describe('Admin | ee | SettingsPage | SSO', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders', async () => {
    render(<SingleSignOnPage />);

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Default role' })).toHaveTextContent('Editor')
    );

    expect(screen.getByRole('heading', { name: 'Single Sign-On' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    expect(screen.getByRole('checkbox', { name: 'Auto-registration' })).toBeInTheDocument();

    expect(screen.getByRole('combobox', { name: 'Default role' })).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Local authentication lock-out' })
    ).toBeInTheDocument();
  });

  it('should disable the form when there is no change', async () => {
    render(<SingleSignOnPage />);

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Default role' })).toHaveTextContent('Editor')
    );

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('should not disable the form when there is a change', async () => {
    render(<SingleSignOnPage />);

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Default role' })).toHaveTextContent('Editor')
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-registration' }));

    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('should only show the "Choose here" placeholder once when no default role is set', async () => {
    server.use(
      http.get('/admin/providers/options', () =>
        HttpResponse.json({
          data: {
            autoRegister: false,
            defaultRole: null,
            ssoLockedRoles: [],
          },
        })
      )
    );

    render(<SingleSignOnPage />);

    const defaultRoleCombobox = await screen.findByRole('combobox', { name: 'Default role' });

    expect(defaultRoleCombobox).toHaveTextContent(/^Choose here$/);
  });

  describe('saving', () => {
    const recordSaves = () => {
      const saves: Array<{ body: Record<string, unknown>; header: string | null }> = [];
      server.use(
        http.put('/admin/providers/options', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          saves.push({ body, header: request.headers.get('X-Strapi-Reauth') });
          return HttpResponse.json({ data: body });
        })
      );
      return saves;
    };

    const changeAndSave = async () => {
      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Default role' })).toHaveTextContent('Editor')
      );
      fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-registration' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };

    it('saves without a step-up while two-factor authentication is off', async () => {
      const saves = recordSaves();
      render(<SingleSignOnPage />);

      await changeAndSave();

      await waitFor(() => expect(saves).toHaveLength(1));
      expect(saves[0].header).toBeNull();
      expect(screen.queryByText('Save the Single Sign-On settings?')).not.toBeInTheDocument();
    });

    describe('with two-factor authentication on', () => {
      const originalFuture = window.strapi.future;

      beforeEach(() => {
        window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };
      });

      afterEach(() => {
        window.strapi.future = originalFuture;
      });

      it('asks for a step-up and sends its token with the save', async () => {
        const { handlers, record } = mockStepUp({ methods: ['totp', 'recovery'] });
        server.use(...handlers);
        const saves = recordSaves();
        const { user } = render(<SingleSignOnPage />);

        await changeAndSave();

        expect(await screen.findByText('Save the Single Sign-On settings?')).toBeInTheDocument();
        expect(saves).toHaveLength(0);

        await user.type(await screen.findByLabelText(/authentication code/i), '123456');
        const dialog = screen.getByRole('alertdialog');
        await user.click(within(dialog).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(saves).toHaveLength(1));
        expect(record.bodies).toEqual([
          { action: 'sso.providers.options.update', method: 'totp', code: '123456' },
        ]);
        expect(saves[0]).toMatchObject({
          body: { autoRegister: true },
          header: 'step-up-token-1',
        });
      });

      it('keeps the dialog open when the server refuses the token', async () => {
        server.use(...mockStepUp({ methods: ['password'] }).handlers);
        server.use(
          http.put('/admin/providers/options', () =>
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
        const { user } = render(<SingleSignOnPage />);

        await changeAndSave();

        await user.type(await screen.findByLabelText(/^your password/i), 'Testing123!');
        const dialog = screen.getByRole('alertdialog');
        await user.click(within(dialog).getByRole('button', { name: 'Save' }));

        expect(
          await screen.findByText(/Your confirmation expired or was already used/)
        ).toBeInTheDocument();
        expect(screen.getByText('Save the Single Sign-On settings?')).toBeInTheDocument();
      });
    });
  });
});
