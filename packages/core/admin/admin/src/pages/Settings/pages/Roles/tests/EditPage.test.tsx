import { fixtures } from '@strapi/admin-test-utils';
import { fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { SUPER_ADMIN_CODE } from '../../../../../../../shared/utils/super-admin';
import { createTeamsFormFields, teamsFieldMounted } from '../../../../../../tests/formFields';
import { initialState } from '../../../../../../tests/store';
import { EditPage } from '../EditPage';

import type { FormFields } from '../../../../../core/apis/FormFields';

/**
 * Logs in a user with the given role code who holds every permission except the email settings
 * one. A token is needed for the auth provider to load the user and their permissions.
 */
const renderEditPage = (roleCode: string, formFields?: FormFields) => {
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
          roles: [{ id: 1, code: roleCode }],
        },
      })
    ),
    http.get('/admin/users/me/permissions', () =>
      HttpResponse.json({
        data: fixtures.permissions.allPermissions.filter(
          (permission) => permission.action !== 'plugin::email.settings.read'
        ),
      })
    )
  );

  const preloadedState = initialState();
  preloadedState.admin_app.token = 'token';

  return render(<EditPage />, {
    initialEntries: ['/settings/roles/1'],
    providerOptions: { storeConfig: { preloadedState }, formFields },
  });
};

const openEmailSettings = async (user: ReturnType<typeof render>['user']) => {
  await waitFor(() => expect(screen.queryByText('Loading content.')).not.toBeInTheDocument());

  await user.click(await screen.findByRole('tab', { name: 'Settings' }));
  await user.click(screen.getByRole('button', { name: /Email/ }));
};

const getEmailSettingsCheckbox = () => screen.getByLabelText('Access the Email Settings page');

describe('Roles | EditPage', () => {
  it('only lets a user grant permissions they hold', async () => {
    const { user } = renderEditPage('strapi-editor');

    await openEmailSettings(user);

    await waitFor(() => expect(getEmailSettingsCheckbox()).toBeDisabled());
  });

  it('opens a role a plugin made read-only for viewing, with the reason', async () => {
    const reason = 'Shared roles are edited in the Control center.';

    server.use(
      http.get('/admin/roles/1', () =>
        HttpResponse.json({
          data: {
            id: 1,
            code: 'shared-reviewer',
            name: 'Shared reviewer',
            description: '',
            readOnly: true,
            readOnlyReason: reason,
          },
        })
      )
    );

    renderEditPage('strapi-editor');

    expect(await screen.findByRole('heading', { name: 'View a role' })).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('opens a role with no reason for editing, as before', async () => {
    renderEditPage('strapi-editor');

    expect(await screen.findByRole('heading', { name: 'Edit a role' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeEnabled();
  });

  it('lets a super admin grant any permission', async () => {
    const { user } = renderEditPage(SUPER_ADMIN_CODE);

    await openEmailSettings(user);

    await waitFor(() => expect(getEmailSettingsCheckbox()).toBeEnabled());
  });

  it('shows an error page instead of the form when the role cannot be loaded', async () => {
    server.use(
      http.get('/admin/roles/1', () =>
        HttpResponse.json(
          { data: null, error: { status: 404, name: 'NotFoundError', message: 'role.notFound' } },
          { status: 404 }
        )
      )
    );

    teamsFieldMounted.mockClear();
    renderEditPage('strapi-editor', createTeamsFormFields('role'));

    expect(
      await screen.findByText('Whoops! Something went wrong. Please, try again.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^Name/ })).not.toBeInTheDocument();
    // A plugin field never mounts without the role it edits
    expect(teamsFieldMounted).not.toHaveBeenCalled();
  });

  describe('saving', () => {
    const CEILING_ERROR_MESSAGE =
      "Some permissions could not be saved because you don't have them yourself.";

    const mockSaves = (permissionsResponse: () => Response) => {
      const calls: string[] = [];

      server.use(
        http.put('/admin/roles/:id/permissions', () => {
          calls.push('permissions');

          return permissionsResponse();
        }),
        http.put('/admin/roles/:id', () => {
          calls.push('role');

          return HttpResponse.json({ data: { id: 1, code: 'strapi-editor', name: 'Renamed' } });
        })
      );

      return calls;
    };

    const renameAndSave = async (user: ReturnType<typeof render>['user']) => {
      await waitFor(() => expect(screen.queryByText('Loading content.')).not.toBeInTheDocument());

      const name = await screen.findByRole('textbox', { name: 'Name' });
      await user.clear(name);
      await user.type(name, 'Renamed');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };

    it('does not save the name when the permissions are rejected, and explains why', async () => {
      const calls = mockSaves(() =>
        HttpResponse.json(
          {
            error: {
              status: 403,
              name: 'ForbiddenError',
              message: 'You cannot grant permissions you do not hold yourself',
              details: { permissions: [{ action: 'plugin::email.settings.read' }] },
            },
          },
          { status: 403 }
        )
      );
      const { user } = renderEditPage('strapi-editor');

      await renameAndSave(user);

      expect(await screen.findByText(CEILING_ERROR_MESSAGE)).toBeInTheDocument();
      expect(calls).toEqual(['permissions']);
    });

    it('shows the server message for another forbidden error', async () => {
      mockSaves(() =>
        HttpResponse.json(
          { error: { status: 403, name: 'ForbiddenError', message: 'Forbidden', details: {} } },
          { status: 403 }
        )
      );
      const { user } = renderEditPage('strapi-editor');

      await renameAndSave(user);

      expect(await screen.findByText('Forbidden')).toBeInTheDocument();
      expect(screen.queryByText(CEILING_ERROR_MESSAGE)).not.toBeInTheDocument();
    });

    it('sends the values of plugin fields with the role', async () => {
      const bodies: unknown[] = [];

      server.use(
        http.put('/admin/roles/:id/permissions', () => HttpResponse.json({ data: [] })),
        http.put('/admin/roles/:id', async ({ request }) => {
          bodies.push(await request.json());

          return HttpResponse.json({ data: { id: 1, code: 'strapi-editor', name: 'Editor' } });
        })
      );

      teamsFieldMounted.mockClear();
      const { user } = renderEditPage('strapi-editor', createTeamsFormFields('role'));

      await user.click(await screen.findByRole('button', { name: 'Teams of 1: null' }));
      await renameAndSave(user);

      await waitFor(() =>
        expect(bodies).toEqual([
          expect.objectContaining({ plugins: { teams: { teams: ['blue'] } } }),
        ])
      );
      // After the save, the field remounts with no value, to load its saved values again
      expect(await screen.findByRole('button', { name: 'Teams of 1: null' })).toBeInTheDocument();
      expect(teamsFieldMounted).toHaveBeenCalledTimes(2);
    });

    it('saves the permissions first, then the name', async () => {
      const calls = mockSaves(() => HttpResponse.json({ data: [] }));
      const { user } = renderEditPage('strapi-editor');

      await renameAndSave(user);

      await waitFor(() => expect(calls).toEqual(['permissions', 'role']));
    });
  });
});
