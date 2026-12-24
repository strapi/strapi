import { fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { mockStepUp } from '../../components/StepUp/tests/stepUpHandlers';
import { ProfilePage } from '../ProfilePage';

import type { Me } from '../../../../shared/contracts/mfa';

const MFA_STATUS: Partial<Me.Response['data']> = {
  enabled: false,
  enabledAt: null,
  recoveryCodesRemaining: 0,
  codesAcknowledged: false,
  required: false,
  graceUntil: null,
  trustedDevicesEnabled: false,
  passkeysEnabled: false,
  hasLocalPassword: true,
  reauthMethods: ['password'],
  recentLoginUntil: null,
};

/** An account with an authenticator app, which steps up with a code. */
const enrolledStepUp = () =>
  mockStepUp({
    methods: ['totp', 'recovery'],
    status: {
      ...MFA_STATUS,
      enabled: true,
      recoveryCodesRemaining: 10,
      reauthMethods: ['totp', 'recovery'],
    },
  });

describe('Profile page', () => {
  const originalIsEnabled = window.strapi.features.isEnabled;
  const originalIsEE = window.strapi.isEE;
  const originalFuture = window.strapi.future;

  beforeAll(() => {
    window.strapi.isEE = true;
    window.strapi.features.isEnabled = () => true;
    window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };

    window.localStorage.setItem('jwtToken', JSON.stringify('token'));
  });

  afterAll(() => {
    window.strapi.isEE = originalIsEE;
    window.strapi.features.isEnabled = originalIsEnabled;
    window.strapi.future = originalFuture;
  });

  it('has no two-factor section, and asks nothing about it, in a build without the feature', async () => {
    window.strapi.future = { isEnabled: () => false };
    const requested: string[] = [];
    const record = ({ request }: { request: Request }) => {
      requested.push(new URL(request.url).pathname);
    };
    server.events.on('request:start', record);

    try {
      const { findByText, queryByRole } = render(<ProfilePage />);
      await findByText('Interface language');

      expect(queryByRole('heading', { name: 'Two-factor authentication' })).not.toBeInTheDocument();
      expect(requested.filter((path) => path.startsWith('/admin/mfa'))).toEqual([]);
    } finally {
      server.events.removeListener('request:start', record);
      window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders and shows the Interface Language section', async () => {
    const { findByText } = render(<ProfilePage />);

    await findByText('Interface language');
  });

  it('should display username if it exists', async () => {
    const { getByText, findByText } = render(<ProfilePage />);
    await findByText('Interface language');

    expect(getByText('yolo')).toBeInTheDocument();
  });

  it('should display the change password section and all its fields', async () => {
    const { getByRole, getByLabelText, findByText } = render(<ProfilePage />);

    await findByText('Interface language');

    expect(
      getByRole('heading', {
        name: 'Change password',
      })
    ).toBeInTheDocument();
    expect(getByLabelText(/current password/i)).toBeInTheDocument();
    expect(getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(getByLabelText(/confirm password/i)).toBeInTheDocument();
  });

  it('should not display the change password section and all the fields if the user role is Locked', async () => {
    server.use(
      http.get('/admin/providers/isSSOLocked', () => {
        return HttpResponse.json({
          data: {
            isSSOLocked: true,
          },
        });
      })
    );

    const { queryByRole, findByText, queryByLabelText } = render(<ProfilePage />);

    const changePasswordHeading = queryByRole('heading', {
      name: 'Change password',
    });

    await findByText('Interface language');

    expect(changePasswordHeading).not.toBeInTheDocument();
    expect(queryByLabelText(/current password/i)).not.toBeInTheDocument();
    expect(queryByLabelText(/^password$/)).not.toBeInTheDocument();
    expect(queryByLabelText(/confirm password/i)).not.toBeInTheDocument();
  });

  it('should display the two-factor authentication section when the status endpoint is available', async () => {
    server.use(http.get('/admin/mfa/me', () => HttpResponse.json({ data: MFA_STATUS })));

    const { findByText, findByRole } = render(<ProfilePage />);

    await findByText('Interface language');

    expect(await findByRole('heading', { name: 'Two-factor authentication' })).toBeInTheDocument();
  });

  it('submitting a two-factor dialog does not also save the profile', async () => {
    // The dialogs render through a portal, but React still bubbles their submit events up the
    // component tree, and the section sits inside the profile form.
    let enrolRequested = false;
    let profileSaved = false;
    server.use(
      ...mockStepUp({ methods: ['password'], status: MFA_STATUS }).handlers,
      http.post('/admin/mfa/enrol', () => {
        enrolRequested = true;
        return HttpResponse.json({
          data: {
            secret: 'JBSWY3DPEHPK3PXP',
            otpauthUrl: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
          },
        });
      }),
      http.put('/admin/users/me', () => {
        profileSaved = true;
        return HttpResponse.json({ data: {} });
      })
    );

    const { user } = render(<ProfilePage />);

    await user.click(
      await screen.findByRole('button', { name: 'Set up two-factor authentication' })
    );
    // Enter in the field submits the dialog's own form.
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!{Enter}');

    await waitFor(() => expect(enrolRequested).toBe(true));
    // Give a stray profile save the same chance to reach the network.
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(profileSaved).toBe(false);
  });

  it('should not display the two-factor authentication section if the user role is Locked', async () => {
    // The status endpoint answers, so the section *would* render. Without this the default handler
    // 404s, the section is absent for that reason alone, and the test passed with the Locked check
    // deleted.
    let statusRequested = false;
    server.use(
      http.get('/admin/providers/isSSOLocked', () => {
        return HttpResponse.json({
          data: {
            isSSOLocked: true,
          },
        });
      }),
      http.get('/admin/mfa/me', () => {
        statusRequested = true;
        return HttpResponse.json({ data: MFA_STATUS });
      })
    );

    const { queryByRole, findByText } = render(<ProfilePage />);

    await findByText('Interface language');

    expect(queryByRole('heading', { name: 'Two-factor authentication' })).not.toBeInTheDocument();
    expect(statusRequested).toBe(false);
  });

  describe('changing the email', () => {
    /**
     * Submits the profile form once Save is enabled. Through the form element: in this harness a
     * click on the header's Save button does not reach the form's submit handler.
     */
    const clickSave = async () => {
      const save = screen.getByRole('button', { name: 'Save' });
      await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'false'));
      fireEvent.submit(save.closest('form')!);
    };

    const capturePut = () => {
      const bodies: Array<Record<string, unknown>> = [];
      server.use(
        http.put('/admin/users/me', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          bodies.push({ ...body, header: request.headers.get('X-Strapi-Reauth') });
          return HttpResponse.json({
            data: {
              id: 1,
              email: body.email,
              firstname: 'michoko',
              lastname: 'ronronscelestes',
              username: 'yolo',
              preferedLanguage: 'en',
              roles: [{ id: 2 }],
              hasLocalPassword: true,
            },
          });
        })
      );
      return bodies;
    };

    it('asks for the current password before saving a new email', async () => {
      server.use(http.get('/admin/mfa/me', () => HttpResponse.json({ data: MFA_STATUS })));
      const bodies = capturePut();
      const { user } = render(<ProfilePage />);
      await screen.findByText('Interface language');

      const email = screen.getByLabelText(/^email/i);
      // Replaced by selecting, not cleared: the form stores an emptied field as null.
      await user.tripleClick(email);
      await user.keyboard('new@michka.fr');
      await clickSave();

      expect(await screen.findByText('Confirm your email change')).toBeInTheDocument();
      expect(bodies).toHaveLength(0);
      // Not enrolled: the password alone.
      expect(screen.queryByLabelText(/authentication code/i)).not.toBeInTheDocument();

      await user.type(
        screen.getByLabelText(/^current password/i, {
          selector: 'input[autocomplete="current-password"]',
        }),
        'Secret123'
      );
      await user.click(screen.getByRole('button', { name: 'Change email' }));

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ email: 'new@michka.fr', currentPassword: 'Secret123' });
      // Without two-factor authentication there is no step-up
      expect(bodies[0].header).toBeNull();
    });

    it('also steps up when two-factor authentication is set up', async () => {
      const { handlers, record } = enrolledStepUp();
      server.use(...handlers);
      const bodies = capturePut();
      const { user } = render(<ProfilePage />);
      await screen.findByText('Interface language');

      const email = screen.getByLabelText(/^email/i);
      // Replaced by selecting, not cleared: the form stores an emptied field as null.
      await user.tripleClick(email);
      await user.keyboard('new@michka.fr');
      await clickSave();

      await user.type(
        await screen.findByLabelText(/^current password/i, {
          selector: 'input[autocomplete="current-password"]',
        }),
        'Secret123'
      );
      await user.type(await screen.findByLabelText(/authentication code/i), ' 123456 ');
      await user.click(screen.getByRole('button', { name: 'Change email' }));

      await waitFor(() => expect(bodies).toHaveLength(1));
      // The current password stays in the body; the step-up travels in the header, never a code
      expect(record.bodies).toEqual([
        { action: 'users.me.credentials', method: 'totp', code: '123456' },
      ]);
      expect(bodies[0]).toMatchObject({
        email: 'new@michka.fr',
        currentPassword: 'Secret123',
        header: 'step-up-token-1',
      });
      expect(bodies[0]).not.toHaveProperty('code');
    });

    it('asks for a new step-up in the dialog when the server refuses the token', async () => {
      const { handlers } = enrolledStepUp();
      server.use(
        ...handlers,
        http.put('/admin/users/me', () =>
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
      const { user } = render(<ProfilePage />);
      await screen.findByText('Interface language');

      await user.tripleClick(screen.getByLabelText(/^email/i));
      await user.keyboard('new@michka.fr');
      await clickSave();

      await user.type(
        await screen.findByLabelText(/^current password/i, {
          selector: 'input[autocomplete="current-password"]',
        }),
        'Secret123'
      );
      await user.type(await screen.findByLabelText(/authentication code/i), '123456');
      await user.click(screen.getByRole('button', { name: 'Change email' }));

      expect(
        await screen.findByText(/Your confirmation expired or was already used/)
      ).toBeInTheDocument();
      expect(screen.getByText('Confirm your email change')).toBeInTheDocument();
    });

    const typeNewPassword = async (user: ReturnType<typeof render>['user']) => {
      await user.type(screen.getByLabelText(/^current password/i), 'Secret123');
      await user.type(screen.getByLabelText(/^password$/i), 'NewSecret123');
      await user.type(screen.getByLabelText(/confirm password/i), 'NewSecret123');
    };

    it('steps up before saving a new password when two-factor authentication is set up', async () => {
      server.use(...enrolledStepUp().handlers);
      const bodies = capturePut();
      const { user } = render(<ProfilePage />);
      await screen.findByText('Interface language');

      await typeNewPassword(user);
      await clickSave();

      expect(await screen.findByText('Confirm your password change')).toBeInTheDocument();
      expect(bodies).toHaveLength(0);
      await user.type(await screen.findByLabelText(/authentication code/i), '123456');
      await user.click(screen.getByRole('button', { name: 'Change password' }));

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({
        password: 'NewSecret123',
        currentPassword: 'Secret123',
        header: 'step-up-token-1',
      });
      expect(bodies[0]).not.toHaveProperty('code');
    });

    it('saves a new password with the current one alone without two-factor authentication', async () => {
      server.use(http.get('/admin/mfa/me', () => HttpResponse.json({ data: MFA_STATUS })));
      const bodies = capturePut();
      const { user } = render(<ProfilePage />);
      await screen.findByText('Interface language');

      await typeNewPassword(user);
      await clickSave();

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ password: 'NewSecret123', currentPassword: 'Secret123' });
      expect(bodies[0]).not.toHaveProperty('code');
      expect(screen.queryByText('Confirm your password change')).not.toBeInTheDocument();
    });

    it('saves other fields without asking when the email is unchanged', async () => {
      const bodies = capturePut();
      const { user } = render(<ProfilePage />);
      await screen.findByText('Interface language');

      const firstname = screen.getByLabelText(/^first name/i);
      await user.tripleClick(firstname);
      await user.keyboard('Kim');
      await clickSave();

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ email: 'michka@michka.fr', firstname: 'Kim' });
      expect(bodies[0]).not.toHaveProperty('currentPassword');
      expect(screen.queryByText('Confirm your email change')).not.toBeInTheDocument();
    });

    it('shows the email as managed by the identity provider for an account with no password', async () => {
      server.use(
        http.get('/admin/users/me', () =>
          HttpResponse.json({
            data: {
              id: 1,
              email: 'michka@michka.fr',
              firstname: 'michoko',
              lastname: 'ronronscelestes',
              username: 'yolo',
              preferedLanguage: 'en',
              roles: [{ id: 2 }],
              hasLocalPassword: false,
            },
          })
        )
      );
      render(<ProfilePage />);
      await screen.findByText('Interface language');

      await waitFor(() => expect(screen.getByLabelText(/^email/i)).toBeDisabled());
      expect(
        screen.getByText('Managed by your identity provider. Ask an administrator to change it.')
      ).toBeInTheDocument();
    });
  });
});
