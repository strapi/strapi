import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';

import { createTeamsFormFields } from '../../../../../../../tests/formFields';
import { EditView } from '../EditViewPage';

describe('ADMIN | Pages | ADMIN TOKENS | EditView', () => {
  describe('create mode', () => {
    it('renders the create form with name and description fields', async () => {
      const { findByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/create'],
      });

      await findByText('Name');
      await findByText('Description');
    });

    it('does not render Token type selector (admin tokens have no type)', async () => {
      const { findByText, queryByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/create'],
      });

      await findByText('Name');
      await waitFor(() => {
        expect(queryByText('Token type')).not.toBeInTheDocument();
      });
    });

    it('renders the admin permissions matrix', async () => {
      const { findByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/create'],
      });

      // Permissions component renders "Plugins" and "Settings" tabs
      await findByText('Plugins');
    });

    it('shows no field of the content API token plugins', async () => {
      render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/create'],
        providerOptions: { formFields: createTeamsFormFields('content-api-token') },
      });

      await screen.findByText('Name');
      expect(screen.queryByRole('button', { name: /^Teams of/ })).not.toBeInTheDocument();
    });
  });

  describe('edit mode — admin token (id: 1)', () => {
    it('renders the token name and description', async () => {
      const { findByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/1'],
      });

      await findByText('My admin token');
      await findByText('This is an admin token');
    });

    it('does not render Token type selector', async () => {
      const { findByText, queryByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/1'],
      });

      await findByText('My admin token');
      await waitFor(() => {
        expect(queryByText('Token type')).not.toBeInTheDocument();
      });
    });

    it('renders the admin permissions matrix', async () => {
      const { findByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/1'],
      });

      await findByText('My admin token');
      await findByText('Plugins');
    });

    const useFetchedToken = (overrides: Record<string, unknown> = {}) =>
      server.use(
        http.get('/admin/admin-tokens/:id', () => {
          return HttpResponse.json({
            data: {
              id: '1',
              name: 'My admin token',
              description: 'Fetched from the server',
              kind: 'admin',
              adminPermissions: [],
              adminUserOwner: {
                id: 1,
                firstname: 'John',
                lastname: 'Doe',
                email: 'john@example.com',
              },
              createdAt: '2021-11-15T00:00:00.000Z',
              ...overrides,
            },
          });
        })
      );

    const createdTokenEntry = (id: string) => ({
      pathname: `/settings/admin-tokens/${id}`,
      state: {
        apiToken: {
          id,
          name: 'My admin token',
          description: 'This is an admin token',
          kind: 'admin',
          accessKey: 'fresh-access-key',
        },
      },
    });

    const LocationState = () => {
      const { state } = useLocation();
      return <span data-testid="location-state">{JSON.stringify(state)}</span>;
    };

    it('keeps showing the access key returned on creation after the token is fetched', async () => {
      useFetchedToken();

      const { findByText, getByText } = render(<EditView />, {
        initialEntries: [createdTokenEntry('1')],
      });

      await findByText('Fetched from the server');
      expect(getByText('fresh-access-key')).toBeInTheDocument();
    });

    it('prefers the access key returned by the server', async () => {
      useFetchedToken({ accessKey: 'server-access-key' });

      const { findByText, queryByText } = render(<EditView />, {
        initialEntries: [createdTokenEntry('1')],
      });

      await findByText('server-access-key');
      expect(queryByText('fresh-access-key')).not.toBeInTheDocument();
    });

    it('drops the access key when the fetched token is a different one', async () => {
      useFetchedToken();

      const { findByText, queryByText } = render(<EditView />, {
        initialEntries: [createdTokenEntry('2')],
      });

      await findByText('Fetched from the server');
      expect(queryByText('fresh-access-key')).not.toBeInTheDocument();
    });

    it('clears the access key from the history state so a reload cannot bring it back', async () => {
      useFetchedToken();

      const { findByText, getByTestId } = render(
        <>
          <EditView />
          <LocationState />
        </>,
        { initialEntries: [createdTokenEntry('1')] }
      );

      await findByText('fresh-access-key');
      await waitFor(() => expect(getByTestId('location-state')).toHaveTextContent('null'));
    });

    it('hides admin permissions matrix when owner-permissions request fails for non-owner edit', async () => {
      server.use(
        http.get('/admin/admin-tokens/:id', () => {
          return HttpResponse.json({
            data: {
              id: '1',
              name: 'My admin token',
              description: 'This is an admin token',
              kind: 'admin',
              adminPermissions: [{ action: 'plugin::email.settings.read', subject: null }],
              adminUserOwner: {
                // current mocked user is id=1 => non-owner path
                id: 2,
                firstname: 'Jane',
                lastname: 'Owner',
                email: 'jane@example.com',
              },
              createdAt: '2021-11-15T00:00:00.000Z',
            },
          });
        }),
        http.get('/admin/admin-tokens/:id/owner-permissions', () => {
          return HttpResponse.json(
            { error: { message: 'failed to load owner perms' } },
            { status: 500 }
          );
        }),
        http.put('/admin/admin-tokens/:id', () =>
          HttpResponse.json({
            data: {
              id: '1',
              name: 'My admin token',
              description: 'This is an admin token',
              kind: 'admin',
              adminPermissions: [],
              adminUserOwner: {
                id: 2,
                firstname: 'Jane',
                lastname: 'Owner',
                email: 'jane@example.com',
              },
              createdAt: '2021-11-15T00:00:00.000Z',
            },
          })
        )
      );

      const { findByText, queryByText } = render(<EditView />, {
        initialEntries: ['/settings/admin-tokens/1'],
      });

      await findByText('My admin token');
      await waitFor(() => {
        expect(queryByText('Plugins')).not.toBeInTheDocument();
      });
    });
  });

  it('shows an error page instead of loading forever when the token cannot be loaded', async () => {
    server.use(
      http.get('/admin/admin-tokens/1', () =>
        HttpResponse.json(
          { data: null, error: { status: 500, name: 'InternalServerError', message: 'Boom' } },
          { status: 500 }
        )
      )
    );

    render(<EditView />, { initialEntries: ['/settings/admin-tokens/1'] });

    expect(
      await screen.findByText('Whoops! Something went wrong. Please, try again.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^Name/ })).not.toBeInTheDocument();
  });
});
