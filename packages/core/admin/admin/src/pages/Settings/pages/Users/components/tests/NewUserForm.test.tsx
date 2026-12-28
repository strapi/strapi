import { act, fireEvent, within } from '@testing-library/react';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { createTeamsFormFields } from '../../../../../../../tests/formFields';
import { mfaRefusal, mockStepUp } from '../../../../../../components/StepUp/tests/stepUpHandlers';
import { ModalForm } from '../NewUserForm';

const UNSAVED_MESSAGE =
  'You have unsaved changes. Are you sure you want to close? All your modifications will be lost.';

/**
 * The open modal sets `pointer-events: none` on the body, so `user.click` refuses to click it.
 * Radix attaches its document listener on a `setTimeout(…, 0)` once the layer mounts.
 */
const clickOutside = async () => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  fireEvent.pointerDown(document.documentElement);
};

const setup = () => {
  const onToggle = jest.fn();
  const utils = render(<ModalForm onToggle={onToggle} />);

  return { ...utils, onToggle };
};

describe('ModalForm (invite user)', () => {
  it('closes on Escape while untouched', async () => {
    const { user, onToggle } = setup();

    await screen.findByRole('textbox', { name: 'First name' });
    await user.keyboard('[Escape]');

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(UNSAVED_MESSAGE)).not.toBeInTheDocument();
  });

  it('asks for confirmation on an outside click once a field is edited', async () => {
    const { user, onToggle } = setup();

    await user.type(await screen.findByRole('textbox', { name: 'First name' }), 'Kai');
    await clickOutside();

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(UNSAVED_MESSAGE);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('closes once the confirmation is accepted', async () => {
    const { user, onToggle } = setup();

    await user.type(await screen.findByRole('textbox', { name: 'First name' }), 'Kai');
    await user.keyboard('[Escape]');
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
  });

  it('asks for confirmation from the Cancel button once a field is edited', async () => {
    const { user, onToggle } = setup();

    await user.type(await screen.findByRole('textbox', { name: 'First name' }), 'Kai');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(UNSAVED_MESSAGE);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('lets a plugin replace the roles field and sends its values with the invite', async () => {
    const bodies: unknown[] = [];

    server.use(
      http.post('/admin/users', async ({ request }) => {
        bodies.push(await request.json());

        return HttpResponse.json({ data: { id: 3, registrationToken: 'token' } });
      })
    );

    render(<ModalForm onToggle={jest.fn()} />, {
      providerOptions: {
        formFields: createTeamsFormFields('user', { replaces: ['roles'] }),
      },
    });

    fireEvent.change(await screen.findByRole('textbox', { name: 'First name' }), {
      target: { value: 'Kai' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
      target: { value: 'kai@doe.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Teams of new: null' }));

    expect(screen.queryByRole('combobox', { name: "User's roles" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));

    await waitFor(() =>
      expect(bodies).toEqual([
        expect.objectContaining({ roles: [], plugins: { teams: { teams: ['blue'] } } }),
      ])
    );
  });

  describe('with two-factor authentication on', () => {
    const originalFuture = window.strapi.future;

    beforeEach(() => {
      window.strapi.future = { isEnabled: (name) => name === 'unstableAdminMfa' };
    });

    afterEach(() => {
      window.strapi.future = originalFuture;
    });

    /** Records each `POST /admin/users` with the step-up header it carried. */
    const recordInvites = () => {
      const requests: Array<{ body: unknown; header: string | null }> = [];
      server.use(
        http.post('/admin/users', async ({ request }) => {
          requests.push({
            body: await request.json(),
            header: request.headers.get('X-Strapi-Reauth'),
          });

          return HttpResponse.json({ data: { id: 3, registrationToken: 'token' } });
        })
      );
      return requests;
    };

    const fillAndInvite = async () => {
      fireEvent.change(await screen.findByRole('textbox', { name: 'First name' }), {
        target: { value: 'Kai' },
      });
      fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
        target: { value: 'kai@doe.com' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    };

    it('asks an enrolled admin for a users.create step-up before inviting', async () => {
      const { handlers, record } = mockStepUp({ methods: ['totp', 'recovery'] });
      server.use(...handlers);
      const requests = recordInvites();
      const { user } = render(<ModalForm onToggle={jest.fn()} />, {
        providerOptions: {
          formFields: createTeamsFormFields('user', { replaces: ['roles'] }),
        },
      });

      await fillAndInvite();
      await user.type(await screen.findByLabelText(/authentication code/i), '123456');
      expect(requests).toHaveLength(0);
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Invite user' }));

      await waitFor(() => expect(requests).toHaveLength(1));
      expect(record.bodies).toEqual([{ action: 'users.create', method: 'totp', code: '123456' }]);
      expect(requests[0]).toEqual({
        body: expect.objectContaining({ firstname: 'Kai', email: 'kai@doe.com' }),
        header: 'step-up-token-1',
      });
      expect(
        await screen.findByText('Copy and share this link to give access to this user')
      ).toBeInTheDocument();
    });

    it('asks for the step-up when the server does, before the two-factor status has loaded', async () => {
      const { handlers } = mockStepUp({ methods: ['totp', 'recovery'] });
      const requests: Array<string | null> = [];
      let releaseStatus = () => {};
      const statusReleased = new Promise<void>((resolve) => {
        releaseStatus = resolve;
      });
      server.use(
        // Holds the status back until the server has refused the invite, then `handlers` answers
        http.get('/admin/mfa/me', async () => {
          await statusReleased;
        }),
        http.post('/admin/users', ({ request }) => {
          const header = request.headers.get('X-Strapi-Reauth');
          requests.push(header);

          if (header) {
            return HttpResponse.json({ data: { id: 3, registrationToken: 'token' } });
          }
          releaseStatus();
          return mfaRefusal('MFA_REAUTH_REQUIRED');
        }),
        ...handlers
      );
      const { user } = render(<ModalForm onToggle={jest.fn()} />, {
        providerOptions: {
          formFields: createTeamsFormFields('user', { replaces: ['roles'] }),
        },
      });

      await fillAndInvite();
      await user.type(await screen.findByLabelText(/authentication code/i), '123456');
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Invite user' }));

      expect(
        await screen.findByText('Copy and share this link to give access to this user')
      ).toBeInTheDocument();
      expect(requests).toEqual([null, 'step-up-token-1']);
    });

    it('invites without a step-up for an admin with a password and no second factor', async () => {
      const { handlers, record } = mockStepUp({ methods: ['password'] });
      server.use(...handlers);
      const requests = recordInvites();
      render(<ModalForm onToggle={jest.fn()} />, {
        providerOptions: {
          formFields: createTeamsFormFields('user', { replaces: ['roles'] }),
        },
      });

      await fillAndInvite();

      await waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0].header).toBeNull();
      expect(record.bodies).toEqual([]);
    });
  });
});
