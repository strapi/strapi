import { within } from '@testing-library/react';
import { render, screen } from '@tests/utils';
import { useLocation } from 'react-router-dom';

import {
  DATE_FILTER,
  DAY_BOUNDS,
  settingsListHooks,
  SPACE_FILTER,
} from '../../../../../../tests/settingsListHooks';
import { useAdminRoles } from '../../../../../hooks/useAdminRoles';
import { ListPage } from '../ListPage';

import type { AdminRole } from '../../../../../hooks/useAdminRoles';

jest.mock('../../../../../hooks/useAdminRoles', () => ({
  useAdminRoles: jest.fn(() => ({
    roles: [
      {
        code: 'strapi-super-admin',
        created_at: '2021-08-24T14:37:20.384Z',
        description: 'Super Admins can access and manage all features and settings.',
        id: 1,
        name: 'Super Admin',
        updatedAt: '2021-08-24T14:37:20.384Z',
        usersCount: 1,
      },
    ],
    isLoading: false,
  })),
}));

const defaultUseAdminRoles = jest.mocked(useAdminRoles).getMockImplementation()!;

const LocationProbe = () => <span data-testid="location">{useLocation().pathname}</span>;

describe('<ListPage />', () => {
  afterEach(() => {
    jest.mocked(useAdminRoles).mockImplementation(defaultUseAdminRoles);
  });

  it('should show a list of roles', async () => {
    const { findByText } = render(<ListPage />);

    expect(await findByText('Super Admin')).toBeInTheDocument();
  });

  it('offers to view a role a plugin made read-only, and not to edit or delete it', async () => {
    jest.mocked(useAdminRoles).mockReturnValue({
      roles: [
        { id: 2, code: 'editor', name: 'Editor', description: '', usersCount: 0 },
        {
          id: 3,
          code: 'shared',
          name: 'Shared reviewer',
          description: '',
          usersCount: 0,
          readOnly: true,
          readOnlyReason: 'Shared roles are edited in the Control center.',
        },
      ],
      isLoading: false,
    } as unknown as ReturnType<typeof useAdminRoles>);

    render(<ListPage />);

    const editorRow = await screen.findByRole('row', { name: /Editor/ });
    const sharedRow = screen.getByRole('row', { name: /Shared reviewer/ });

    expect(within(editorRow).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(editorRow).getByRole('button', { name: 'Delete' })).toBeInTheDocument();

    expect(within(sharedRow).getByRole('button', { name: 'View' })).toBeInTheDocument();
    expect(within(sharedRow).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(sharedRow).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(within(sharedRow).getByRole('button', { name: 'Duplicate' })).toBeInTheDocument();
  });

  it('opens a role on row click for a user who can update roles but not create them', async () => {
    jest.mocked(useAdminRoles).mockReturnValue({
      roles: [
        { id: 2, code: 'editor', name: 'Editor', description: '', usersCount: 0 },
        {
          id: 3,
          code: 'shared',
          name: 'Shared reviewer',
          description: '',
          usersCount: 0,
          readOnly: true,
          readOnlyReason: 'Shared roles are edited in the Control center.',
        },
      ],
      isLoading: false,
    } as unknown as ReturnType<typeof useAdminRoles>);

    const { user } = render(
      <>
        <ListPage />
        <LocationProbe />
      </>,
      {
        providerOptions: {
          permissions: (defaults) =>
            defaults.filter((permission) => permission.action !== 'admin::roles.create'),
        },
      }
    );

    // Each row offers only the actions the user can take: View alone on the read-only role
    const sharedRow = await screen.findByRole('row', { name: /Shared reviewer/ });
    expect(within(sharedRow).getByRole('button', { name: 'View' })).toBeInTheDocument();

    await user.click(screen.getByText('Editor'));

    expect(screen.getByTestId('location')).toHaveTextContent('/2');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.click(screen.getByText('Shared reviewer'));

    expect(screen.getByTestId('location')).toHaveTextContent('/3');
  });
});

const providerOptions = {
  runHookWaterfall: settingsListHooks({
    after: 'description',
    column: {
      name: 'available-in',
      label: 'Available in',
      cellFormatter: (role: AdminRole) => <span>places of {role.name}</span>,
    },
    filter: SPACE_FILTER,
  }),
};

const nameFilterOptions = {
  runHookWaterfall: settingsListHooks({
    after: 'description',
    column: { name: 'available-in', label: 'Available in' },
    filter: { name: 'name', label: 'Name', type: 'string' },
  }),
};

describe('<ListPage /> | plugin columns and filters', () => {
  it('shows the plugin column after the core column it names', async () => {
    render(<ListPage />, {
      providerOptions,
    });

    const cell = await screen.findByText('places of Super Admin');
    const row = screen
      .getAllByRole('row')
      .find((tr) => within(tr).queryByText('places of Super Admin'));
    const cells = within(row!).getAllByRole('gridcell');
    // The design system's table gives header cells the gridcell role too
    const headers = within(screen.getAllByRole('row')[0])
      .getAllByRole('gridcell')
      .map((th) => th.textContent);

    expect(cells.findIndex((td) => td.contains(cell))).toBe(2);
    expect(headers.slice(0, 4)).toEqual(['Name', 'Description', 'Available in', 'Users']);
  });

  it('shows the plugin dropdown and sends its value with the roles request', async () => {
    render(<ListPage />, {
      providerOptions,
      initialEntries: ['/?plugins[spaces][space]=france'],
    });

    expect(await screen.findByRole('combobox', { name: 'Space' })).toHaveTextContent('France');
    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        plugins: { spaces: { space: 'france' } },
      }),
      expect.anything()
    );
  });

  it('sends a Filters popover filter with the search in the roles request', async () => {
    render(<ListPage />, {
      providerOptions: {
        runHookWaterfall: settingsListHooks({
          after: 'description',
          column: { name: 'available-in', label: 'Available in' },
          filter: { name: 'name', label: 'Name', type: 'string' },
        }),
      },
      initialEntries: ['/?_q=edit&filters[$and][0][name][$eq]=Editor'],
    });

    expect(await screen.findByRole('button', { name: 'Filters' })).toBeInTheDocument();
    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: { $and: [{ name: { $containsi: 'edit' } }, { name: { $eq: 'Editor' } }] },
      }),
      expect.anything()
    );
  });

  it('encodes the popover filter values and skips a malformed $and', async () => {
    render(<ListPage />, {
      providerOptions: nameFilterOptions,
      initialEntries: ['/?filters[$and][0][name][$eq]=R%26D'],
    });

    await screen.findByText('Super Admin');
    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters: { $and: [{ name: { $eq: 'R%26D' } }] } }),
      expect.anything()
    );

    render(<ListPage />, {
      providerOptions: nameFilterOptions,
      initialEntries: ['/?filters[$and]=abc'],
    });

    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters: undefined }),
      expect.anything()
    );
  });

  it('sends a plugin date filter as the bounds of its day', async () => {
    render(<ListPage />, {
      providerOptions: {
        runHookWaterfall: settingsListHooks({
          after: 'description',
          column: { name: 'available-in', label: 'Available in' },
          filter: DATE_FILTER,
        }),
      },
      initialEntries: ['/?filters[$and][0][reviewedAt][$eq]=2023-10-31'],
    });

    await screen.findByText('Super Admin');
    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: {
          $and: [
            {
              reviewedAt: {
                $gte: encodeURIComponent(DAY_BOUNDS.$gte),
                $lt: encodeURIComponent(DAY_BOUNDS.$lt),
              },
            },
          ],
        },
      }),
      expect.anything()
    );
  });

  it('ignores the filters of the URL when no plugin adds a popover filter', async () => {
    render(<ListPage />, {
      providerOptions,
      initialEntries: ['/?filters[$and][0][name][$eq]=Editor'],
    });

    await screen.findByText('Super Admin');
    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters: undefined }),
      expect.anything()
    );
  });

  it('sends the search alone as before when no popover filter is set', async () => {
    render(<ListPage />, { providerOptions, initialEntries: ['/?_q=edit'] });

    await screen.findByText('Super Admin');
    expect(useAdminRoles).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters: { name: { $containsi: 'edit' } } }),
      expect.anything()
    );
  });
});
