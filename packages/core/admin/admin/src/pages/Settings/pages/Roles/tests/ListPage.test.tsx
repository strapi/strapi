import { initialState } from '@tests/store';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import {
  DATE_FILTER,
  DAY_BOUNDS,
  settingsListHooks,
  SPACE_FILTER,
} from '../../../../../../tests/settingsListHooks';
import { useAdminRoles } from '../../../../../hooks/useAdminRoles';
import { ListPage } from '../ListPage';

import type { MfaEnforcementSettings } from '../../../../../../../shared/contracts/security-settings';
import type { AdminRole } from '../../../../../hooks/useAdminRoles';

const mockIsMfaFeatureEnabled = jest.fn(() => false);
jest.mock('../../../../../utils/mfaFeature', () => ({
  ...jest.requireActual('../../../../../utils/mfaFeature'),
  isMfaFeatureEnabled: () => mockIsMfaFeatureEnabled(),
}));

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
      {
        code: 'strapi-editor',
        created_at: '2021-08-24T14:37:20.384Z',
        description: 'Editors can manage and publish contents.',
        id: 2,
        name: 'Editor',
        updatedAt: '2021-08-24T14:37:20.384Z',
        usersCount: 3,
      },
    ],
    isLoading: false,
  })),
}));

const renderList = ({ canReadSecurity = true } = {}) => {
  const preloadedState = initialState();
  if (canReadSecurity) {
    preloadedState.admin_app.permissions = {
      ...preloadedState.admin_app.permissions,
      settings: {
        ...preloadedState.admin_app.permissions.settings,
        security: {
          main: [{ action: 'admin::security-settings.read', subject: null }],
          read: [{ action: 'admin::security-settings.read', subject: null }],
          update: [{ action: 'admin::security-settings.update', subject: null }],
        },
      } as typeof preloadedState.admin_app.permissions.settings,
    };
  }

  return render(<ListPage />, { providerOptions: { storeConfig: { preloadedState } } });
};

const mockSecuritySettings = (mfa: MfaEnforcementSettings, mfaExemptRoles: string[] = []) =>
  server.use(
    http.get('/admin/security-settings', () =>
      HttpResponse.json({
        data: {
          mfa,
          trustedDevices: { enabled: false, days: 30 },
          passkeys: { enabled: false },
          mfaExemptRoles,
        },
      })
    )
  );

describe('<ListPage />', () => {
  afterEach(() => mockIsMfaFeatureEnabled.mockReturnValue(false));

  it('should show a list of roles', async () => {
    const { findByText } = render(<ListPage />);

    expect(await findByText('Super Admin')).toBeInTheDocument();
  });

  describe('Two-factor column', () => {
    beforeEach(() => mockIsMfaFeatureEnabled.mockReturnValue(true));

    it('marks only the selected roles as Required', async () => {
      mockSecuritySettings({ mode: 'optional', graceDays: 7, requiredRoles: ['2'] });
      renderList();

      expect(await screen.findByText('Two-factor')).toBeInTheDocument();
      const editorRow = screen.getByText('Editor').closest('tr') as HTMLElement;
      const adminRow = screen.getByText('Super Admin').closest('tr') as HTMLElement;
      await waitFor(() => expect(editorRow).toHaveTextContent('Required'));
      expect(adminRow).not.toHaveTextContent('Required');
    });

    it('marks every role as Required when everyone is required', async () => {
      mockSecuritySettings({ mode: 'required', graceDays: 7, requiredRoles: [] });
      renderList();

      expect(await screen.findAllByText('Required')).toHaveLength(2);
    });

    it('leaves a role the server exempts (locked to SSO) empty, like the users list', async () => {
      mockSecuritySettings({ mode: 'required', graceDays: 7, requiredRoles: [] }, ['2']);
      renderList();

      expect(await screen.findAllByText('Required')).toHaveLength(1);
      const editorRow = screen.getByRole('row', { name: /Editor/ });
      expect(editorRow).not.toHaveTextContent('Required');
    });

    it('leaves the column empty when nothing is required', async () => {
      mockSecuritySettings({ mode: 'off', graceDays: 7, requiredRoles: [] });
      renderList();

      expect(await screen.findByText('Two-factor')).toBeInTheDocument();
      expect(screen.queryByText('Required')).not.toBeInTheDocument();
    });

    it('has no column when the caller cannot read the security settings', async () => {
      mockSecuritySettings({ mode: 'required', graceDays: 7, requiredRoles: [] });
      renderList({ canReadSecurity: false });

      await screen.findByText('Editor');
      expect(screen.queryByText('Two-factor')).not.toBeInTheDocument();
    });

    it('has no column when the feature flag is off', async () => {
      mockIsMfaFeatureEnabled.mockReturnValue(false);
      mockSecuritySettings({ mode: 'required', graceDays: 7, requiredRoles: [] });
      renderList();

      await screen.findByText('Editor');
      expect(screen.queryByText('Two-factor')).not.toBeInTheDocument();
    });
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
    const cells = Array.from(cell.closest('tr')!.querySelectorAll('td'));
    const headers = Array.from(document.querySelectorAll('thead th'), (th) => th.textContent);

    expect(cells.indexOf(cell.closest('td')!)).toBe(2);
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
