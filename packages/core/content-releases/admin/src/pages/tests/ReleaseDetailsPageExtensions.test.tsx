import { within } from '@testing-library/react';
import { render, server, screen, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import { HOOKS } from '../../constants';
import {
  ReleaseDetailsPage,
  type InjectReleaseDetailsColumnsArgs,
  type ReleaseGroupHeaderProps,
} from '../ReleaseDetailsPage';

import { mockReleaseDetailsPageData } from './mockReleaseDetailsPageData';

/** The components plugins added to the zones of the `content-releases` admin plugin */
const mockZones: Record<
  string,
  Array<{ name: string; Component: React.ComponentType<{ release: { name: string } }> }>
> = {};
const mockPlugin = {
  getInjectedComponents: (container: string, block: string) =>
    mockZones[`${container}.${block}`] ?? [],
};
const mockGetPlugin = (pluginId: string) =>
  pluginId === 'content-releases' ? mockPlugin : undefined;

jest.mock('@strapi/admin/strapi-admin', () => {
  const actual = jest.requireActual('@strapi/admin/strapi-admin');

  return {
    ...actual,
    useRBAC: jest.fn(() => ({
      isLoading: false,
      allowedActions: {
        canUpdate: true,
        canDelete: true,
        canPublish: true,
        canDeleteAction: true,
      },
    })),
    // The test app has no plugins: this one gives the zones above
    useStrapiApp: (name: string, getter: (state: object) => unknown) =>
      actual.useStrapiApp(name, (state: object) => getter({ ...state, getPlugin: mockGetPlugin })),
  };
});

const plannedRelease = {
  ...mockReleaseDetailsPageData.withActionsHeaderData.data,
  status: 'ready',
  releaseCondition: 'all_or_nothing',
  failureReason: null,
  totalPublishedEntries: null,
  totalUnpublishedEntries: null,
  totalSkippedEntries: null,
  actions: { meta: { count: 2, notReadyCount: 0 } },
};

const action = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  type: 'publish',
  entryDocumentId: `doc-${id}`,
  entry: { id, documentId: `doc-${id}` },
  contentType: {
    uid: 'api::article.article',
    displayName: 'Article',
    mainFieldValue: `article ${id}`,
  },
  locale: null,
  status: 'draft',
  isEntryValid: true,
  outcome: null,
  reason: null,
  ...overrides,
});

const mockRelease = (
  release: Record<string, unknown>,
  groups: Record<string, unknown[]> = { Article: [action(1)] }
) => {
  const groupByRequest = jest.fn();

  server.use(
    http.get('/content-releases/:releaseId', () => HttpResponse.json({ data: release })),
    http.get('/content-releases/:releaseId/actions', ({ request }) => {
      groupByRequest(new URL(request.url).searchParams.get('groupBy'));

      return HttpResponse.json({
        data: groups,
        meta: {
          pagination: { page: 1, pageSize: 10, total: 1, pageCount: 1 },
          contentTypes: {},
          components: {},
        },
      });
    })
  );

  return groupByRequest;
};

const renderPage = ({
  search = '',
  runHookWaterfall,
}: {
  search?: string;
  runHookWaterfall?: (name: string, initialValue: unknown) => unknown;
} = {}) =>
  render(
    <Routes>
      <Route path="/content-releases/:releaseId" element={<ReleaseDetailsPage />} />
    </Routes>,
    {
      initialEntries: [{ pathname: '/content-releases/3', search }],
      providerOptions: runHookWaterfall ? { runHookWaterfall } : undefined,
    }
  );

afterEach(() => {
  Object.keys(mockZones).forEach((key) => delete mockZones[key]);
});

describe('Read-only release', () => {
  it('hides edit, delete and publish, and shows the reason', async () => {
    mockRelease({
      ...plannedRelease,
      readOnly: true,
      readOnlyReason: 'Managed from the Control center',
    });

    const { user } = renderPage();

    expect(await screen.findByText('Managed from the Control center')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Release edit and delete menu' }));

    expect(screen.queryByRole('menuitem', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('still lets the user remove an entry and change its action', async () => {
    mockRelease({ ...plannedRelease, readOnly: true, readOnlyReason: 'Managed elsewhere' });

    renderPage();

    expect(await screen.findByRole('button', { name: 'Remove from release' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Unpublish' })).toBeEnabled();
  });

  it('keeps edit, delete and publish without a reason', async () => {
    mockRelease(plannedRelease);

    const { user } = renderPage();

    expect(await screen.findByRole('button', { name: 'Publish' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Release edit and delete menu' }));

    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });
});

describe('Read-only entries', () => {
  it('locks an entry a plugin flags, with its reason', async () => {
    mockRelease(plannedRelease, {
      Article: [
        action(1, { readOnly: true, readOnlyReason: 'Central entries are added centrally' }),
        action(2),
      ],
    });

    renderPage();

    const rows = await screen.findAllByRole('row');
    const findRow = (name: string) =>
      rows.find((row) => within(row).queryByText(name) !== null) as HTMLElement;
    const lockedRow = findRow('article 1');
    const openRow = findRow('article 2');

    expect(
      within(lockedRow).getByLabelText('Central entries are added centrally')
    ).toBeInTheDocument();
    expect(within(lockedRow).getByRole('radio', { name: 'Unpublish' })).toBeDisabled();
    expect(
      within(lockedRow).queryByRole('button', { name: 'Remove from release' })
    ).not.toBeInTheDocument();

    expect(within(openRow).getByRole('radio', { name: 'Unpublish' })).toBeEnabled();
    expect(
      within(openRow).getByRole('button', { name: 'Remove from release' })
    ).toBeInTheDocument();
  });

  it('gives a default reason when the plugin gives none', async () => {
    mockRelease(plannedRelease, { Article: [action(1, { readOnly: true })] });

    renderPage();

    expect(await screen.findByLabelText('You can’t change this entry.')).toBeInTheDocument();
  });
});

describe('Information zones', () => {
  it('renders the plugin components with the release', async () => {
    const Info = jest.fn(({ release }) => <p>Info for {release.name}</p>);
    const Status = jest.fn(() => <span>France</span>);
    mockZones['releaseDetailsView.informations'] = [{ name: 'spaces', Component: Info }];
    mockZones['releaseDetailsView.status'] = [{ name: 'spaces', Component: Status }];
    mockRelease(plannedRelease);

    renderPage();

    expect(await screen.findByText(`Info for ${plannedRelease.name}`)).toBeInTheDocument();
    expect(screen.getByText('France')).toBeInTheDocument();
    expect(Status).toHaveBeenCalledWith(
      expect.objectContaining({ release: expect.objectContaining({ id: plannedRelease.id }) }),
      expect.anything()
    );
  });

  it('shows the information on an empty release too', async () => {
    mockZones['releaseDetailsView.informations'] = [
      { name: 'spaces', Component: () => <p>Space info</p> },
    ];
    mockRelease({ ...plannedRelease, actions: { meta: { count: 0 } } }, {});

    renderPage();

    expect(await screen.findByText('Space info')).toBeInTheDocument();
  });
});

describe('Plugin group by', () => {
  const GroupHeader = ({ groupName, actions }: ReleaseGroupHeaderProps) => (
    <span>
      Space {groupName} ({actions.length})
    </span>
  );
  const withSpacesOption = (name: string, initialValue: unknown) =>
    name === HOOKS.INJECT_RELEASE_GROUP_BY_OPTIONS
      ? { options: [{ pluginId: 'spaces', label: 'Spaces', GroupHeader }] }
      : initialValue;

  it('offers the option and sends it to the server', async () => {
    const groupByRequest = mockRelease(plannedRelease);

    const { user } = renderPage({ runHookWaterfall: withSpacesOption });

    await user.click(await screen.findByRole('combobox', { name: 'Group by' }));
    await user.click(screen.getByRole('option', { name: 'Spaces' }));

    await waitFor(() => expect(groupByRequest).toHaveBeenLastCalledWith('plugin::spaces'));
  });

  it("renders the plugin's group header instead of the badge", async () => {
    mockRelease(plannedRelease, { France: [action(1), action(2)] });

    renderPage({ search: '?groupBy=plugin::spaces', runHookWaterfall: withSpacesOption });

    expect(await screen.findByText('Space France (2)')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Group by' })).toHaveTextContent('Spaces');
  });

  it('sends no group by without one in the URL', async () => {
    const groupByRequest = mockRelease(plannedRelease);

    renderPage({ runHookWaterfall: withSpacesOption });

    await waitFor(() => expect(groupByRequest).toHaveBeenCalled());
    expect(groupByRequest).toHaveBeenLastCalledWith(null);
  });

  it('still renders when a handler returns nothing', async () => {
    mockRelease(plannedRelease);

    renderPage({
      runHookWaterfall: (name, initialValue) =>
        name === HOOKS.INJECT_RELEASE_GROUP_BY_OPTIONS ? undefined : initialValue,
    });

    expect(await screen.findByRole('combobox', { name: 'Group by' })).toBeInTheDocument();
  });

  it('falls back to content types when the plugin is gone', async () => {
    const groupByRequest = mockRelease(plannedRelease);

    renderPage({ search: '?groupBy=plugin::spaces' });

    await waitFor(() => expect(groupByRequest).toHaveBeenCalled());
    expect(groupByRequest).not.toHaveBeenCalledWith('plugin::spaces');
    expect(groupByRequest).toHaveBeenLastCalledWith('contentType');
  });

  it('leaves out an option without a plugin id or a label, and a second one per plugin', async () => {
    mockRelease(plannedRelease);

    const { user } = renderPage({
      runHookWaterfall: (name, initialValue) =>
        name === HOOKS.INJECT_RELEASE_GROUP_BY_OPTIONS
          ? {
              options: [
                { label: 'Broken' },
                { pluginId: 'nolabel', label: null },
                { pluginId: 'spaces', label: 'Spaces' },
                { pluginId: 'spaces', label: 'Spaces again' },
              ],
            }
          : initialValue,
    });

    await user.click(await screen.findByRole('combobox', { name: 'Group by' }));

    expect(screen.getByRole('option', { name: 'Spaces' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Broken' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Spaces again' })).not.toBeInTheDocument();
  });
});

describe('Plugin columns', () => {
  const withFruitColumn = (name: string, initialValue: unknown) => {
    if (name === 'ContentReleases/pages/ReleaseDetails/add-locale-in-releases') {
      const { displayedHeaders } = initialValue as { displayedHeaders: unknown[] };

      return {
        displayedHeaders: [
          ...displayedHeaders,
          { name: 'locale', label: { id: 'locale', defaultMessage: 'locale' } },
        ],
        hasI18nEnabled: true,
      };
    }

    if (name === HOOKS.INJECT_COLUMN_IN_RELEASE_DETAILS_TABLE) {
      const [entryName, locale, ...otherHeaders] = (initialValue as InjectReleaseDetailsColumnsArgs)
        .displayedHeaders;

      return {
        displayedHeaders: [
          entryName,
          locale,
          {
            name: 'fruit',
            label: 'Fruit',
            cellFormatter: (action: { fruit?: string }) => action.fruit,
          },
          ...otherHeaders,
        ],
      };
    }

    return initialValue;
  };

  it('shows the cell of each entry in the column the plugin placed', async () => {
    mockRelease(plannedRelease, {
      Article: [action(1, { fruit: 'apple' }), action(2, { fruit: 'banana' })],
    });

    renderPage({ runHookWaterfall: withFruitColumn });

    await screen.findByText('article 1');

    const headers = within(screen.getAllByRole('row')[0]).getAllByRole('gridcell');

    expect(headers.map((header) => header.textContent)).toEqual([
      'name',
      'locale',
      'Fruit',
      'content-type',
      'action',
      'status',
    ]);

    const rows = screen.getAllByRole('row');
    const findRow = (name: string) =>
      rows.find((row) => within(row).queryByText(name) !== null) as HTMLElement;

    expect(within(findRow('article 1')).getAllByRole('gridcell')[2]).toHaveTextContent('apple');
    expect(within(findRow('article 2')).getAllByRole('gridcell')[2]).toHaveTextContent('banana');
  });

  it('shows the cell in a release that ran', async () => {
    mockRelease(
      { ...plannedRelease, releasedAt: '2024-01-01T10:00:00.000Z', status: 'done' },
      { Article: [action(1, { fruit: 'apple', entry: null, outcome: 'published' })] }
    );

    renderPage({ runHookWaterfall: withFruitColumn });

    expect(await screen.findByText('apple')).toBeInTheDocument();
  });
});
