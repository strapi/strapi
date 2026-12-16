import * as React from 'react';

import { unstable_SettingsListToolbarSelect as SettingsListToolbarSelect } from '@strapi/admin/strapi-admin';
import { within } from '@testing-library/react';
import { act, fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { useDispatch } from 'react-redux';
import { useLocation, useNavigate } from 'react-router-dom';

import { HOOKS } from '../../../constants';
import { uploadApi } from '../../../services/api';
import { useDeleteAssetMutation } from '../../../services/assets';
import { AssetsPage } from '../AssetsPage';

import type { File } from '../../../../../shared/contracts/files';
import type { Folder } from '../../../../../shared/contracts/folders';

/**
 * Infinite scroll is driven by an IntersectionObserver, which the shared test
 * setup stubs out with a no-op — the sentinel never reports itself visible.
 * Mocking the sentinel hook to expose its `onLoadMore` is what lets a test
 * reach page 2.
 */
let mockShowLoadMoreSentinel: () => void = () => {};

/** Set by a test to see uploads, which run through XHR in the app */
let mockUploadFiles: jest.Mock | null = null;

jest.mock('../../../services/api', () => {
  const actual = jest.requireActual('../../../services/api');

  return {
    ...actual,
    useUploadFilesMutation: (...args: unknown[]) =>
      mockUploadFiles ? [mockUploadFiles, {}] : actual.useUploadFilesMutation(...args),
  };
});

jest.mock('../hooks/useInfiniteScrollSentinel', () => {
  const { useRef } = jest.requireActual('react');

  return {
    useInfiniteScrollSentinel: ({ onLoadMore }: { onLoadMore: () => void }) => {
      mockShowLoadMoreSentinel = () => onLoadMore();

      return useRef(null);
    },
  };
});

const createAsset = (id: number, name: string): File => ({
  id,
  name,
  hash: `hash_${id}`,
  ext: '.png',
  mime: 'image/png',
  url: `/uploads/${name}`,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
});

const createFolder = (id: number, name: string) => ({
  id,
  name,
  pathId: id,
  path: `/${id}`,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  children: { count: 0 },
  files: { count: 0 },
});

/** Surfaces the router search string so tests can assert on `?_q=`. */
const LocationProbe = () => {
  const { search } = useLocation();

  return <span data-testid="location-search">{search}</span>;
};

/**
 * Folder navigation without coupling the test to the sidebar markup, which
 * would also mean mocking `/upload/folder-structure`.
 */
const NavProbe = () => {
  const navigate = useNavigate();

  return (
    <>
      <button type="button" onClick={() => navigate('/')}>
        Go to root
      </button>
      <button type="button" onClick={() => navigate('/?folder=1')}>
        Go to folder 1
      </button>
    </>
  );
};

const respondWithAssets = (results: File[]) =>
  server.use(
    http.get('*/upload/files', () =>
      HttpResponse.json({
        results,
        pagination: { page: 1, pageSize: 20, pageCount: 1, total: results.length },
      })
    )
  );

const respondWithFolders = (
  data: Array<ReturnType<typeof createFolder> & Pick<Folder, 'readOnly' | 'readOnlyReason'>>
) => server.use(http.get('*/upload/folders', () => HttpResponse.json({ data })));

const renderPage = (search = '') =>
  render(
    <>
      <AssetsPage />
      <LocationProbe />
      <NavProbe />
    </>,
    { initialEntries: [`/${search}`] }
  );

/**
 * Pass the accessible name when the page can still show the "Loading..." heading:
 * the loaded title replaces it with a new element, so the first h1 found can be the
 * detached loading one.
 */
const findHeading = (name?: string | RegExp) => screen.findByRole('heading', { level: 1, name });

const RESULT_COUNT_PATTERN = /^\d+ results?$/;

const findResultCount = () => screen.findByText(RESULT_COUNT_PATTERN);

/**
 * The context menu stays shut until `useRBAC` commits `assets.create`. That
 * commit is the effect's promise continuation, so yield once and then read
 * the header button. A one-second `findBy` can expire while the coverage run
 * is still inside that continuation.
 */
const waitForCreatePermission = async () => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  expect(screen.getByRole('button', { name: 'New' })).toBeInTheDocument();
};

describe('AssetsPage search', () => {
  beforeEach(() => {
    respondWithAssets([createAsset(1, 'image.png')]);
  });

  describe('search combined with list filters', () => {
    /** Captures the query string of every /upload/files request. */
    const captureFileRequests = () => {
      const requests: string[] = [];
      server.use(
        http.get('*/upload/files', ({ request }) => {
          requests.push(new URL(request.url).search);
          return HttpResponse.json({
            results: [createAsset(1, 'kitten.png')],
            pagination: { page: 1, pageSize: 20, pageCount: 1, total: 1 },
          });
        })
      );
      return requests;
    };

    it('sends the search term and the type filter in the same request', async () => {
      const requests = captureFileRequests();

      renderPage('?_q=kitten&filters=type:is:picture');

      await findHeading();

      // The folder item count fetches /upload/files too (pageSize=1), and request
      // order between the two is not part of the contract — pick the list page.
      const findListRequest = () =>
        requests
          .map((request) => decodeURIComponent(request))
          .find((request) => request.includes('pageSize=20'));

      await waitFor(() => expect(findListRequest()).toBeDefined());
      const listRequest = findListRequest()!;
      // Both facets on the wire: global search + mime clause, no folder scope.
      expect(listRequest).toContain('_q=kitten');
      expect(listRequest).toContain('[mime][$contains]=image');
      expect(listRequest).not.toContain('[folder]');
    });

    it('shows the filter badge and the result count together', async () => {
      captureFileRequests();

      renderPage('?_q=kitten&filters=type:is:picture');

      expect(await screen.findByTestId('filter-badge')).toHaveTextContent('Picture');
      expect(await findResultCount()).toBeInTheDocument();
    });
  });

  it('shows the folder title and item count when not searching', async () => {
    renderPage();

    expect(await findHeading()).toHaveTextContent('Home (1 item)');
  });

  it('keeps the folder title and item count while searching', async () => {
    respondWithAssets([createAsset(1, 'image.png'), createAsset(2, 'other.png')]);

    renderPage('?_q=img');

    expect(await findHeading()).toHaveTextContent('Home (2 items)');
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent('Search results');
  });

  it('counts matching folders and assets together next to the search field', async () => {
    respondWithAssets([createAsset(1, 'report.png')]);
    respondWithFolders([createFolder(1, 'reports'), createFolder(2, 'report-archive')]);

    renderPage('?_q=report');

    await waitFor(async () => expect(await findResultCount()).toHaveTextContent('3 results'));
  });

  it('uses the singular form for a single result', async () => {
    respondWithAssets([createAsset(1, 'report.png')]);
    respondWithFolders([]);

    renderPage('?_q=report');

    await waitFor(async () => expect(await findResultCount()).toHaveTextContent('1 result'));
  });

  it('shows no result count when not searching', async () => {
    renderPage();

    await findHeading();

    expect(screen.queryByText(RESULT_COUNT_PATTERN)).not.toBeInTheDocument();
  });

  it('leaves the folder heading count assets-only when not searching', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);
    respondWithFolders([createFolder(1, 'reports'), createFolder(2, 'report-archive')]);

    renderPage();

    expect(await findHeading()).toHaveTextContent('Home (1 item)');
  });

  // The side nav is `display: none` outside the medium breakpoint, which puts it
  // outside jsdom's accessibility tree — hence the test ids rather than roles.
  const findFolderTreeRows = () => screen.findAllByTestId(/^folder-tree-/);

  it('keeps the Home highlight while searching from the root', async () => {
    renderPage('?_q=img');

    await findFolderTreeRows();

    expect(screen.getByTestId('folder-tree-home')).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the folder tree highlight while the search is scoped to the current folder', async () => {
    renderPage('?folder=1&_q=img');

    const row = await screen.findByTestId('folder-tree-node-1');

    await waitFor(() => expect(row).toHaveAttribute('aria-current', 'page'));
  });

  it('suppresses the folder tree highlight while searching all media', async () => {
    renderPage('?folder=1&_q=img&searchAll=true');

    const rows = await findFolderTreeRows();

    expect(rows.filter((row) => row.hasAttribute('aria-current'))).toHaveLength(0);
  });

  it('highlights the current folder when not searching', async () => {
    renderPage();

    await findFolderTreeRows();

    expect(screen.getByTestId('folder-tree-home')).toHaveAttribute('aria-current', 'page');
  });

  it('restores the tree highlight once the search is cleared', async () => {
    respondWithAssets([]);
    server.use(http.get('*/upload/folders', () => HttpResponse.json({ data: [] })));

    const { user } = renderPage('?_q=nothing');

    await user.click(await screen.findByRole('button', { name: 'Clear search' }));

    await waitFor(() => {
      expect(screen.getByTestId('folder-tree-home')).toHaveAttribute('aria-current', 'page');
    });
  });

  it('does not flash a zero count while a settled keystroke is in flight', async () => {
    respondWithAssets([createAsset(1, 'image.png'), createAsset(2, 'other.png')]);

    const { user } = renderPage();

    expect(await findHeading()).toHaveTextContent('Home (2 items)');

    // Hold the search response open so the transition render is observable.
    let releaseSearch: () => void = () => {};
    const searchResponded = new Promise<void>((resolve) => {
      releaseSearch = resolve;
    });
    server.use(
      http.get('*/upload/files', async () => {
        await searchResponded;
        return HttpResponse.json({
          results: [createAsset(3, 'img.png')],
          pagination: { page: 1, pageSize: 20, pageCount: 1, total: 1 },
        });
      })
    );

    await user.type(screen.getByRole('searchbox', { name: 'Search for an asset' }), 'img');

    // 1 matching folder + the 2 assets still on screen, never a zero.
    await waitFor(() => {
      expect(screen.getByText(RESULT_COUNT_PATTERN)).toHaveTextContent('3 results');
    });

    releaseSearch();

    await waitFor(() => {
      expect(screen.getByText(RESULT_COUNT_PATTERN)).toHaveTextContent('2 results');
    });
  });

  /**
   * Crossing the search/no-search boundary inside a folder used to change the
   * `folder` argument too, which fires `useInfiniteAssets`' folder reset and
   * wipes the accumulator. The wipe only becomes visible once more than one
   * page has been accumulated — the reset back to page 1 is what re-runs the
   * memo over the emptied accumulator — hence the paging in these two tests.
   */
  describe('transitions inside a folder', () => {
    const PAGE_ONE = Array.from({ length: 20 }, (_, index) =>
      createAsset(index + 1, `page-one-${index}.png`)
    );
    const PAGE_TWO = [createAsset(100, 'page-two.png')];
    const ROOT_ASSETS = [createAsset(300, 'root.png')];

    /**
     * Two pages of assets for the folder list, one page for the search, and a
     * distinct single asset at the root so a test can prove it left the folder.
     * `filters` is serialized unencoded, so the root list is the one asking for
     * a `$null` parent.
     */
    const respondWithPagedAssets = () =>
      server.use(
        http.get('*/upload/files', ({ request }) => {
          if (request.url.includes('$null')) {
            return HttpResponse.json({
              results: ROOT_ASSETS,
              pagination: { page: 1, pageSize: 20, pageCount: 1, total: ROOT_ASSETS.length },
            });
          }

          const isPageTwo = new URL(request.url).searchParams.get('page') === '2';

          return HttpResponse.json({
            results: isPageTwo ? PAGE_TWO : PAGE_ONE,
            pagination: { page: isPageTwo ? 2 : 1, pageSize: 20, pageCount: 2, total: 21 },
          });
        })
      );

    /**
     * Holds the next `/upload/files` response open so the transition render is
     * observable, and returns the release function.
     */
    const holdAssetsResponse = (results: File[]) => {
      let release: () => void = () => {};
      const responded = new Promise<void>((resolve) => {
        release = resolve;
      });

      server.use(
        http.get('*/upload/files', async () => {
          await responded;

          return HttpResponse.json({
            results,
            pagination: { page: 1, pageSize: 20, pageCount: 1, total: results.length },
          });
        })
      );

      return () => release();
    };

    beforeEach(() => {
      // No folders, so a wiped asset list would surface the empty state.
      server.use(http.get('*/upload/folders', () => HttpResponse.json({ data: [] })));
    });

    /** Reports the load-more sentinel as visible, which fetches the next page. */
    const scrollToLoadMore = async () => {
      await act(async () => {
        mockShowLoadMoreSentinel();
      });
    };

    it('keeps every loaded page when a folder is re-entered and scrolled again', async () => {
      respondWithPagedAssets();

      const { user } = renderPage('?folder=1');

      expect(await screen.findByText('page-one-0.png')).toBeInTheDocument();

      await scrollToLoadMore();
      expect(await screen.findByText('page-two.png')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Go to root' }));
      expect(await screen.findByText('root.png')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Go to folder 1' }));
      await scrollToLoadMore();

      expect(await screen.findByText('page-two.png')).toBeInTheDocument();
      expect(screen.getByText('page-one-0.png')).toBeInTheDocument();
      expect(screen.getAllByText(/^page-one-/)).toHaveLength(20);
    });

    it('brings the loaded pages back when a folder is re-entered, without scrolling again', async () => {
      respondWithPagedAssets();

      const { user } = renderPage('?folder=1');

      expect(await screen.findByText('page-one-0.png')).toBeInTheDocument();

      await scrollToLoadMore();
      expect(await screen.findByText('page-two.png')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Go to root' }));
      expect(await screen.findByText('root.png')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Go to folder 1' }));

      // No second `scrollToLoadMore` on purpose: coming back shows what had been
      // read, not page 1 with all the scrolling to do over.
      expect(await screen.findByText('page-two.png')).toBeInTheDocument();
      expect(screen.getAllByText(/^page-one-/)).toHaveLength(20);
    });

    it('refetches an earlier page after a mutation invalidation (the subscribers node is rendered)', async () => {
      // Page-level guard for the "caller must render `subscribers`" contract: if
      // AssetsPage drops that node, page 1 stops being subscribed, so the rename
      // below never reaches the list and this test fails.
      let hasRenamed = false;

      server.use(
        http.get('*/upload/files', ({ request }) => {
          const isPageTwo = new URL(request.url).searchParams.get('page') === '2';

          if (isPageTwo) {
            return HttpResponse.json({
              results: [createAsset(100, 'page-two.png')],
              pagination: { page: 2, pageSize: 20, pageCount: 2, total: 21 },
            });
          }

          const firstRow = hasRenamed
            ? createAsset(1, 'renamed-0.png')
            : createAsset(1, 'page-one-0.png');
          const rest = Array.from({ length: 19 }, (_, index) =>
            createAsset(index + 2, `page-one-${index + 1}.png`)
          );

          return HttpResponse.json({
            results: [firstRow, ...rest],
            pagination: { page: 1, pageSize: 20, pageCount: 2, total: 21 },
          });
        }),
        http.delete('*/upload/files/:id', () => {
          // Stand in for the server-side change; page 1's next fetch is renamed.
          hasRenamed = true;
          return HttpResponse.json({ data: {} });
        })
      );

      // Triggers a `{ Asset, LIST }` invalidation from outside the list, the way
      // a real delete/rename does, without wiring the drawer or bulk bar.
      const DeleteProbe = () => {
        const [deleteAsset] = useDeleteAssetMutation();
        return (
          <button type="button" onClick={() => deleteAsset(100)}>
            delete-probe
          </button>
        );
      };

      const { user } = render(
        <>
          <AssetsPage />
          <DeleteProbe />
        </>,
        { initialEntries: ['/?folder=1'] }
      );

      expect(await screen.findByText('page-one-0.png')).toBeInTheDocument();

      await scrollToLoadMore();
      expect(await screen.findByText('page-two.png')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'delete-probe' }));

      // Page 1 was refetched through its subscriber, so the rename shows without
      // a reload. Fails if AssetsPage stops rendering the subscribers node.
      expect(await screen.findByText('renamed-0.png')).toBeInTheDocument();
      expect(screen.queryByText('page-one-0.png')).not.toBeInTheDocument();
    });

    it('keeps the folder assets rendered while a search started inside a folder is in flight', async () => {
      respondWithPagedAssets();

      const { user } = renderPage('?folder=1');

      expect(await screen.findByText('page-one-0.png')).toBeInTheDocument();

      await scrollToLoadMore();
      expect(await screen.findByText('page-two.png')).toBeInTheDocument();

      const releaseSearch = holdAssetsResponse([createAsset(200, 'match.png')]);

      await user.type(screen.getByRole('searchbox', { name: 'Search for an asset' }), 'match');

      expect(await findResultCount()).toBeInTheDocument();

      // The folder's assets must still be on screen — no blank, no empty state.
      expect(screen.getByText('page-one-0.png')).toBeInTheDocument();
      expect(screen.getByText('page-two.png')).toBeInTheDocument();
      expect(screen.queryByText('No results found')).not.toBeInTheDocument();

      releaseSearch();

      expect(await screen.findByText('match.png')).toBeInTheDocument();
      expect(screen.queryByText('page-one-0.png')).not.toBeInTheDocument();
    });

    it('keeps the search results rendered while a search cleared inside a folder is in flight', async () => {
      respondWithPagedAssets();

      const { user } = renderPage('?folder=1&_q=match');

      expect(await screen.findByText('page-one-0.png')).toBeInTheDocument();

      await scrollToLoadMore();
      expect(await screen.findByText('page-two.png')).toBeInTheDocument();

      const releaseFolder = holdAssetsResponse([createAsset(200, 'in-folder.png')]);

      // The empty state's "Clear search" action isn't rendered while there are
      // results, so clear the toolbar input instead.
      await user.click(screen.getByRole('button', { name: 'Clear' }));

      await waitFor(() => {
        expect(screen.queryByText(RESULT_COUNT_PATTERN)).not.toBeInTheDocument();
      });

      expect(screen.getByText('page-one-0.png')).toBeInTheDocument();
      expect(screen.getByText('page-two.png')).toBeInTheDocument();
      expect(screen.queryByText('No assets yet')).not.toBeInTheDocument();

      releaseFolder();

      expect(await screen.findByText('in-folder.png')).toBeInTheDocument();
      expect(screen.queryByText('page-one-0.png')).not.toBeInTheDocument();
    });
  });

  it('preserves ?folder= so clearing the search is reversible', async () => {
    renderPage('?folder=1&_q=img');

    await findHeading();

    expect(screen.getByTestId('location-search')).toHaveTextContent('folder=1');
  });

  describe('no results', () => {
    beforeEach(() => {
      respondWithAssets([]);
      server.use(http.get('*/upload/folders', () => HttpResponse.json({ data: [] })));
    });

    it('renders the search empty state rather than the no-assets one', async () => {
      renderPage('?_q=nothing');

      expect(await screen.findByText('No results found')).toBeInTheDocument();
      expect(screen.queryByText('No assets yet')).not.toBeInTheDocument();
    });

    it('removes _q when the Clear search button is used', async () => {
      const { user } = renderPage('?_q=nothing');

      await user.click(await screen.findByRole('button', { name: 'Clear search' }));

      await waitFor(() => {
        expect(screen.getByTestId('location-search')).not.toHaveTextContent('_q');
      });
    });

    it('hides the result count after the search is cleared', async () => {
      const { user } = renderPage('?_q=nothing');

      await user.click(await screen.findByRole('button', { name: 'Clear search' }));

      await waitFor(() => {
        expect(screen.queryByText(RESULT_COUNT_PATTERN)).not.toBeInTheDocument();
      });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Home');
    });
  });

  describe('bulk move from a global search', () => {
    it('validates the destinations against the hit\u2019s real parent, not the open folder', async () => {
      // "B" lives under "A", but the search ran from the root. Deriving the
      // location from `?folder=` would hide Media Library (reported as already
      // at root) and offer A, which is the one no-op destination.
      respondWithAssets([]);
      server.use(
        http.get('*/upload/folders', () =>
          HttpResponse.json({ data: [{ ...createFolder(3, 'B'), parent: { id: 4, name: 'A' } }] })
        ),
        http.get('*/upload/folder-structure', () =>
          HttpResponse.json({
            data: [{ id: 4, name: 'A', children: [{ id: 3, name: 'B', children: [] }] }],
          })
        )
      );

      const { user } = renderPage('?_q=B');

      await user.click(await screen.findByRole('checkbox', { name: 'Select B' }));
      await user.click(screen.getByRole('button', { name: 'Move' }));

      await user.click(await screen.findByRole('combobox'));

      expect(await screen.findByRole('option', { name: 'Media Library' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'A' })).not.toBeInTheDocument();
    });
  });

  describe('search scope', () => {
    /** Decoded query strings of every assets and folders list request. */
    const captureListRequests = () => {
      const files: string[] = [];
      const folders: string[] = [];

      server.use(
        http.get('*/upload/files', ({ request }) => {
          files.push(decodeURIComponent(new URL(request.url).search));
          return HttpResponse.json({
            results: [createAsset(1, 'cat.png')],
            pagination: { page: 1, pageSize: 20, pageCount: 1, total: 1 },
          });
        }),
        http.get('*/upload/folders', ({ request }) => {
          folders.push(decodeURIComponent(new URL(request.url).search));
          return HttpResponse.json({ data: [] });
        })
      );

      return { files, folders };
    };

    const searchesFor = (requests: string[]) =>
      requests.filter((request) => request.includes('_q=cat'));

    it('limits a search inside a folder to that folder and its subfolders', async () => {
      const requests = captureListRequests();

      renderPage('?folder=1&_q=cat');

      await waitFor(() => expect(searchesFor(requests.files)).not.toHaveLength(0));
      await waitFor(() => expect(searchesFor(requests.folders)).not.toHaveLength(0));

      // Every search request is scoped: none goes out before the folder path is known.
      searchesFor(requests.files).forEach((request) => {
        expect(request).toContain('[folderPath]=/1');
        expect(request).toContain('[folderPath][$startsWith]=/1/');
        expect(request).not.toContain('[folder][id]');
      });
      searchesFor(requests.folders).forEach((request) => {
        expect(request).toContain('[path][$startsWith]=/1/');
        expect(request).not.toContain('[parent][id]');
      });
    });

    it('searches the whole library when "Search all media" is on', async () => {
      const requests = captureListRequests();

      renderPage('?folder=1&_q=cat&searchAll=true');

      await waitFor(() => expect(searchesFor(requests.files)).not.toHaveLength(0));
      await waitFor(() => expect(searchesFor(requests.folders)).not.toHaveLength(0));

      searchesFor(requests.files).forEach((request) => {
        expect(request).not.toContain('folderPath');
        expect(request).not.toContain('[folder]');
      });
      searchesFor(requests.folders).forEach((request) => {
        expect(request).not.toContain('[path]');
        expect(request).not.toContain('[parent][id]');
      });
    });

    it('offers "Search all media", off, while searching inside a folder', async () => {
      renderPage('?folder=1&_q=cat');

      expect(await screen.findByRole('switch', { name: 'Search all media' })).not.toBeChecked();
    });

    it('does not offer "Search all media" at the root', async () => {
      renderPage('?_q=cat');

      expect(await findResultCount()).toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: 'Search all media' })).not.toBeInTheDocument();
    });

    it('does not offer "Search all media" inside a folder without a search term', async () => {
      renderPage('?folder=1');

      expect(await findHeading(/test/)).toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: 'Search all media' })).not.toBeInTheDocument();
    });

    it('shows no result count while the folder scope is still loading', async () => {
      captureListRequests();
      let releaseFolder: () => void = () => {};
      const folderResponded = new Promise<void>((resolve) => {
        releaseFolder = resolve;
      });
      server.use(
        http.get('*/upload/folders/:id', async () => {
          await folderResponded;
          return HttpResponse.json({ data: { ...createFolder(1, 'test'), parent: null } });
        })
      );

      renderPage('?folder=1&_q=cat');

      await screen.findByRole('switch', { name: 'Search all media' });
      expect(screen.queryByText(RESULT_COUNT_PATTERN)).not.toBeInTheDocument();
      const statusesWhileLoading = screen.getAllByRole('status');

      releaseFolder();

      await waitFor(async () => expect(await findResultCount()).toHaveTextContent('1 result'));
      const resultCount = screen.getByText(RESULT_COUNT_PATTERN);
      expect(resultCount).toHaveAttribute('role', 'status');
      expect(statusesWhileLoading).toContain(resultCount);
    });

    it('shows an error rather than loading forever when the folder request fails', async () => {
      const requests = captureListRequests();
      server.use(
        http.get('*/upload/folders/:id', () =>
          HttpResponse.json({ error: { status: 500, name: 'ApplicationError' } }, { status: 500 })
        )
      );

      renderPage('?folder=1&_q=cat');

      expect(
        await screen.findByText('An error occurred while fetching assets.')
      ).toBeInTheDocument();
      expect(searchesFor(requests.files)).toHaveLength(0);
      expect(searchesFor(requests.folders)).toHaveLength(0);
      expect(screen.queryByText(RESULT_COUNT_PATTERN)).not.toBeInTheDocument();
    });

    it('widens the search and records it in the URL when the switch is turned on', async () => {
      const requests = captureListRequests();

      const { user } = renderPage('?folder=1&_q=cat');

      await user.click(await screen.findByRole('switch', { name: 'Search all media' }));

      await waitFor(() => {
        expect(screen.getByTestId('location-search')).toHaveTextContent('searchAll=true');
      });
      expect(screen.getByRole('switch', { name: 'Search all media' })).toBeChecked();
      await waitFor(() => {
        expect(searchesFor(requests.files).some((request) => !request.includes('folderPath'))).toBe(
          true
        );
      });
    });
  });
});

describe('AssetsPage keeping filtered lists up to date', () => {
  const originalFuture = window.strapi.future;

  beforeEach(() => {
    window.strapi.future = { isEnabled: () => true };
    respondWithFolders([]);
  });

  afterEach(() => {
    window.strapi.future = originalFuture;
  });

  /** Unmounts and remounts the page against the same store, like leaving it and coming back. */
  const PageToggle = () => {
    const [isShown, setIsShown] = React.useState(true);

    return (
      <>
        <button type="button" onClick={() => setIsShown((shown) => !shown)}>
          Toggle page
        </button>
        {isShown && <AssetsPage />}
      </>
    );
  };

  /** Answers with `results` and counts the list requests (the folder count asks for pageSize=1). */
  const captureListRequests = (results: File[]) => {
    const requests: string[] = [];
    server.use(
      http.get('*/upload/files', ({ request }) => {
        const { search } = new URL(request.url);

        if (search.includes('pageSize=20')) {
          requests.push(search);
        }

        return HttpResponse.json({
          results,
          pagination: { page: 1, pageSize: 20, pageCount: 1, total: results.length },
        });
      })
    );
    return requests;
  };

  const leaveAndReturn = async (user: ReturnType<typeof render>['user']) => {
    await user.click(screen.getByRole('button', { name: 'Toggle page' }));
    await user.click(screen.getByRole('button', { name: 'Toggle page' }));
  };

  /** Stands in for a Content Manager save, which invalidates `CountDocuments`. */
  const SaveEntry = () => {
    const dispatch = useDispatch();

    return (
      <button
        type="button"
        onClick={() => dispatch(uploadApi.util.invalidateTags(['CountDocuments']))}
      >
        Save entry
      </button>
    );
  };

  it('asks the server again for a usage-filtered list', async () => {
    captureListRequests([createAsset(1, 'unused.png')]);
    const { user } = render(<PageToggle />, { initialEntries: ['/?filters=usage:is:unused'] });

    expect(await screen.findByText('unused.png')).toBeInTheDocument();

    // An entry saved meanwhile started using the asset.
    const requests = captureListRequests([]);
    await leaveAndReturn(user);

    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('unused.png')).not.toBeInTheDocument());
  });

  it('reuses the cached list for other filters', async () => {
    captureListRequests([createAsset(1, 'picture.png')]);
    const { user } = render(<PageToggle />, { initialEntries: ['/?filters=type:is:picture'] });

    expect(await screen.findByText('picture.png')).toBeInTheDocument();

    const requests = captureListRequests([createAsset(1, 'picture.png')]);
    await leaveAndReturn(user);

    expect(await screen.findByText('picture.png')).toBeInTheDocument();
    expect(requests).toHaveLength(0);
  });

  it('asks the server again for an open usage-filtered list when an entry is saved', async () => {
    captureListRequests([createAsset(1, 'unused.png')]);
    const { user } = render(
      <>
        <AssetsPage />
        <SaveEntry />
      </>,
      { initialEntries: ['/?filters=usage:is:unused'] }
    );

    expect(await screen.findByText('unused.png')).toBeInTheDocument();

    // The saved entry now uses the asset.
    const requests = captureListRequests([]);
    await user.click(screen.getByRole('button', { name: 'Save entry' }));

    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('unused.png')).not.toBeInTheDocument());
  });

  it('leaves other filtered lists alone when an entry is saved', async () => {
    captureListRequests([createAsset(1, 'picture.png')]);
    const { user } = render(
      <>
        <AssetsPage />
        <SaveEntry />
      </>,
      { initialEntries: ['/?filters=type:is:picture'] }
    );

    expect(await screen.findByText('picture.png')).toBeInTheDocument();

    const requests = captureListRequests([createAsset(1, 'picture.png')]);
    await user.click(screen.getByRole('button', { name: 'Save entry' }));

    // Gives a refetch, if one were triggered, the time to go out.
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    expect(requests).toHaveLength(0);
  });
});

describe('AssetsPage mobile folder breadcrumb', () => {
  const FOLDER_NAMES: Record<number, string> = { 1: 'Photos', 2: 'Events', 3: 'Paris' };

  const findBreadcrumb = () => screen.findByRole('navigation', { name: 'Folder navigation' });
  const queryBreadcrumb = () => screen.queryByRole('navigation', { name: 'Folder navigation' });

  beforeEach(() => {
    respondWithAssets([]);
    respondWithFolders([]);
    server.use(
      http.get('*/upload/folder-structure', () =>
        HttpResponse.json({
          data: [
            {
              id: 1,
              name: 'Photos',
              children: [
                { id: 2, name: 'Events', children: [{ id: 3, name: 'Paris', children: [] }] },
              ],
            },
          ],
        })
      ),
      http.get('*/upload/folders/:id', ({ params }) => {
        const id = Number(params.id);

        return HttpResponse.json({
          data: { ...createFolder(id, FOLDER_NAMES[id]), files: { count: 2 } },
        });
      })
    );
  });

  it('keeps the plain title at the root', async () => {
    renderPage();

    expect(await findHeading()).toHaveTextContent('Home (0 items)');
    expect(queryBreadcrumb()).not.toBeInTheDocument();
  });

  it('goes back to the root from a first-level folder', async () => {
    const { user } = renderPage('?folder=1');

    const breadcrumb = await findBreadcrumb();
    expect(await findHeading('Photos')).toBeInTheDocument();
    expect(screen.getByText('2 items')).toBeInTheDocument();
    expect(
      within(breadcrumb).queryByRole('button', { name: 'Show more folders' })
    ).not.toBeInTheDocument();

    await user.click(within(breadcrumb).getByRole('button', { name: 'Home' }));

    await waitFor(() => {
      expect(screen.getByTestId('location-search')).not.toHaveTextContent('folder');
    });
  });

  it('lists the ancestors between Home and a deeper folder, shallowest first', async () => {
    const { user } = renderPage('?folder=3');

    const breadcrumb = await findBreadcrumb();
    expect(await findHeading('Paris')).toBeInTheDocument();
    expect(screen.getByText('2 items')).toBeInTheDocument();

    await user.click(within(breadcrumb).getByRole('button', { name: 'Show more folders' }));

    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Photos', 'Events']);

    await user.click(screen.getByRole('menuitem', { name: 'Events' }));

    await waitFor(() => {
      expect(screen.getByTestId('location-search')).toHaveTextContent('?folder=2');
    });
  });

  it('goes back to the root from a deeper folder', async () => {
    const { user } = renderPage('?folder=3');

    const breadcrumb = await findBreadcrumb();
    await user.click(within(breadcrumb).getByRole('button', { name: 'Home' }));

    await waitFor(() => {
      expect(screen.getByTestId('location-search')).not.toHaveTextContent('folder');
    });
  });

  it.each([
    [
      'cannot be loaded',
      () => HttpResponse.json({ error: { status: 500, message: 'boom' } }, { status: 500 }),
    ],
    ['does not hold the folder', () => HttpResponse.json({ data: [] })],
  ])('still offers Home when the folder tree %s', async (_, resolver) => {
    server.use(http.get('*/upload/folder-structure', resolver));
    const { user } = renderPage('?folder=3');

    const breadcrumb = await findBreadcrumb();
    expect(await findHeading('Paris')).toBeInTheDocument();
    expect(
      within(breadcrumb).queryByRole('button', { name: 'Show more folders' })
    ).not.toBeInTheDocument();

    await user.click(within(breadcrumb).getByRole('button', { name: 'Home' }));

    await waitFor(() => {
      expect(screen.getByTestId('location-search')).not.toHaveTextContent('folder');
    });
  });

  it('keeps the plain folder title while searching inside a folder', async () => {
    renderPage('?folder=3&_q=x');

    // The sidebar row proves the folder structure has loaded.
    await screen.findByText('Paris');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Paris (2 items)' })
    ).toBeInTheDocument();
    expect(queryBreadcrumb()).not.toBeInTheDocument();
  });

  it('keeps the plain title on desktop, where the sidebar is visible', async () => {
    const { matchMedia } = window;
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    try {
      renderPage('?folder=3');

      await screen.findByText('Paris');

      expect(await findHeading()).toHaveTextContent('Paris (2 items)');
      expect(queryBreadcrumb()).not.toBeInTheDocument();
    } finally {
      window.matchMedia = matchMedia;
    }
  });
});

describe('AssetsPage main-area context menu', () => {
  // The menu listens on the scrolling column the admin layout marks, so this is
  // also the strip below the list that no descendant of the page covers.
  const rightClickBackground = () => {
    // eslint-disable-next-line testing-library/no-node-access
    const column = document.querySelector('[data-strapi-main-content]');

    if (!column) {
      throw new Error('the admin layout did not render its main column');
    }

    fireEvent.contextMenu(column, { clientX: 200, clientY: 300 });
  };

  it('offers the same creation actions as the New menu', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    renderPage();
    await waitForCreatePermission();

    rightClickBackground();

    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'New folder',
      'File upload',
      'File upload from URL',
    ]);
  });

  it('reaches the page header band, whose empty space is part of the same surface', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    renderPage();
    await waitForCreatePermission();

    // The heading is inert, so a press on it is background rather than a
    // control. The header used to sit outside the wrapped area entirely, which
    // made its whole band a dead zone.
    fireEvent.contextMenu(screen.getByRole('heading', { level: 1 }), {
      clientX: 200,
      clientY: 40,
    });

    expect(await screen.findAllByRole('menuitem')).toHaveLength(3);
  });

  it('leaves the table header row to the browser, since sorting will make it interactive', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);
    // Grid is the default view, and only the table has a header row.
    window.localStorage.setItem('STRAPI_UPLOAD_LIBRARY_VIEW', '1');

    try {
      renderPage();
      await waitForCreatePermission();

      // Wrapping the header brought `thead` inside the hit area, so the explicit
      // `thead` exclusion is now what keeps it out.
      const table = await screen.findByRole('grid');
      // eslint-disable-next-line testing-library/no-node-access
      const columnHeader = table.querySelector('thead th') as HTMLElement;

      fireEvent.contextMenu(columnHeader, { clientX: 200, clientY: 120 });

      expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    } finally {
      window.localStorage.removeItem('STRAPI_UPLOAD_LIBRARY_VIEW');
    }
  });

  it('opens the asset actions on a table row too', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);
    // Grid is the default view.
    window.localStorage.setItem('STRAPI_UPLOAD_LIBRARY_VIEW', '1');

    try {
      renderPage();
      await waitForCreatePermission();

      // eslint-disable-next-line testing-library/no-node-access
      const row = (await screen.findByText('image.png')).closest('[role="row"]');
      fireEvent.contextMenu(row!, { clientX: 40, clientY: 40 });

      // `getBy`, deliberately: the provider resolves the permissions and hands
      // them to the menu, so the items are there the moment the menu is. A
      // retry here would hide the empty-popup window coming back.
      const menu = within(await screen.findByRole('menu'));
      expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
      expect(menu.queryByRole('menuitem', { name: 'New folder' })).not.toBeInTheDocument();
    } finally {
      window.localStorage.removeItem('STRAPI_UPLOAD_LIBRARY_VIEW');
    }
  });

  it('opens the folder actions on a folder card', async () => {
    respondWithAssets([]);
    respondWithFolders([createFolder(1, 'reports')]);

    renderPage();
    await waitForCreatePermission();

    // eslint-disable-next-line testing-library/no-node-access
    const card = (await screen.findByText('reports')).closest('[data-native-context-menu]');
    fireEvent.contextMenu(card!, { clientX: 30, clientY: 30 });

    const menu = within(await screen.findByRole('menu'));
    expect(await menu.findByRole('menuitem', { name: 'Rename folder' })).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'Delete folder' })).toBeInTheDocument();
    // Not the background create menu.
    expect(menu.queryByRole('menuitem', { name: 'New folder' })).not.toBeInTheDocument();
  });

  it('creates the folder inside the folder currently open', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);
    respondWithFolders([]);
    server.use(
      http.get('*/upload/folders/:id', () =>
        HttpResponse.json({ data: { id: 1, name: 'Photos', pathId: 1, path: '/1', parent: null } })
      )
    );

    const { user } = renderPage('?folder=1');
    await waitForCreatePermission();

    rightClickBackground();
    await user.click(await screen.findByRole('menuitem', { name: 'New folder' }));

    expect(await screen.findByText('New folder in Photos')).toBeInTheDocument();
  });

  it('opens the file picker from File upload', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    const { user } = renderPage();
    await waitForCreatePermission();

    // The hidden input the header "New > File upload" also clicks.
    // eslint-disable-next-line testing-library/no-node-access
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const click = jest.spyOn(fileInput, 'click').mockImplementation(() => {});

    rightClickBackground();
    await user.click(await screen.findByRole('menuitem', { name: 'File upload' }));

    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it('opens the asset actions on a card rather than the create menu', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    renderPage();
    await waitForCreatePermission();

    // eslint-disable-next-line testing-library/no-node-access
    const card = (await screen.findByText('image.png')).closest('[data-native-context-menu]');
    fireEvent.contextMenu(card!, { clientX: 20, clientY: 20 });

    // The card's own actions, not "New folder" / "File upload": the background
    // gesture stays background-only.
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'New folder' })).not.toBeInTheDocument();
  });

  it('leaves the browser menu alone on an asset the role has no action for', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    render(<AssetsPage />, {
      initialEntries: ['/'],
      providerOptions: {
        permissions: (defaults: Array<{ action: string }>) =>
          defaults.filter(
            (permission) =>
              ![
                'plugin::upload.assets.update',
                'plugin::upload.assets.copy-link',
                'plugin::upload.assets.download',
              ].includes(permission.action)
          ),
      },
    });
    await waitForCreatePermission();

    // eslint-disable-next-line testing-library/no-node-access
    const card = (await screen.findByText('image.png')).closest('[data-native-context-menu]');

    // `true` means nothing called `preventDefault`.
    await waitFor(() =>
      expect(fireEvent.contextMenu(card!, { clientX: 20, clientY: 20 })).toBe(true)
    );
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('gives focus back to the card when the menu is closed with Escape', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    const { user } = renderPage();
    await waitForCreatePermission();

    // eslint-disable-next-line testing-library/no-node-access
    const card = (await screen.findByText('image.png')).closest<HTMLElement>(
      '[data-native-context-menu]'
    );
    fireEvent.contextMenu(card!, { clientX: 20, clientY: 20 });
    expect(await screen.findByRole('menu')).toBeInTheDocument();

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await waitFor(() => expect(card).toHaveFocus());
  });

  it('offers the creation actions on the empty parts of the folder tree sidebar', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    renderPage();
    await waitForCreatePermission();

    // Text queries, not roles: the side nav is hidden below the medium breakpoint.
    fireEvent.contextMenu(screen.getByText('Folders'), { clientX: 40, clientY: 200 });

    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByRole('menuitem', { name: 'New folder' })).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'File upload' })).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'File upload from URL' })).toBeInTheDocument();
  });

  it('opens only the folder actions on a folder tree row', async () => {
    respondWithAssets([]);
    server.use(
      http.get('*/upload/folder-structure', () =>
        HttpResponse.json({ data: [{ id: 4, name: 'Photos', children: [] }] })
      )
    );

    renderPage();
    await waitForCreatePermission();

    // The row itself rather than its button: buttons are skipped by the sidebar
    // menu anyway, the row's padding is what the tree has to claim.
    // eslint-disable-next-line testing-library/no-node-access
    const row = (await screen.findByTestId('folder-tree-node-4')).closest(
      '[data-native-context-menu]'
    );
    fireEvent.contextMenu(row!, { clientX: 40, clientY: 200 });

    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByRole('menuitem', { name: 'Delete folder' })).toBeInTheDocument();
    expect(menu.queryByRole('menuitem', { name: 'New folder' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('menu')).toHaveLength(1);
  });

  // Smoke cover only. The bug this came from — a second right-click doing
  // nothing — needs `pointerdown` and `contextmenu` to land in one task so the
  // dismissed menu's cleanup runs after the next one mounted. `fireEvent` acts
  // between them, so jsdom always wins the race the browser loses. The real
  // guard is the e2e.
  it('opens a menu on a second right-click', async () => {
    respondWithAssets([createAsset(1, 'image.png'), createAsset(2, 'photo.png')]);

    renderPage();
    await waitForCreatePermission();

    // eslint-disable-next-line testing-library/no-node-access
    const first = (await screen.findByText('image.png')).closest('[data-native-context-menu]');
    fireEvent.contextMenu(first!, { clientX: 20, clientY: 20 });
    expect(await screen.findByRole('menu')).toBeInTheDocument();

    // A right-click while a menu is open is a dismiss *and* an open.
    // eslint-disable-next-line testing-library/no-node-access
    const second = (await screen.findByText('photo.png')).closest('[data-native-context-menu]');
    fireEvent.pointerDown(second!, { button: 2 });
    fireEvent.contextMenu(second!, { clientX: 80, clientY: 80 });

    expect(await screen.findByRole('menu')).toBeInTheDocument();
  });

  it('offers the selection actions when the clicked card is part of one', async () => {
    respondWithAssets([createAsset(1, 'image.png'), createAsset(2, 'photo.png')]);

    const { user } = renderPage();
    await waitForCreatePermission();

    await user.click(await screen.findByRole('checkbox', { name: 'Select image.png' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select photo.png' }));

    // eslint-disable-next-line testing-library/no-node-access
    const card = (await screen.findByText('image.png')).closest('[data-native-context-menu]');
    fireEvent.contextMenu(card!, { clientX: 20, clientY: 20 });

    // Scoped to the menu: the bulk actions bar shows the same count, which is
    // the point — one wording for "what is selected", wherever it is stated.
    const menu = within(await screen.findByRole('menu'));

    // The count leads, and only the actions that mean something for a set.
    expect(menu.getByText('2 items selected')).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'Move' })).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    // Single-item actions have no meaning for a selection.
    expect(menu.queryByRole('menuitem', { name: 'Replace media' })).not.toBeInTheDocument();
  });

  it('leads the background menu with the selection actions when something is selected', async () => {
    respondWithAssets([createAsset(1, 'image.png'), createAsset(2, 'photo.png')]);

    const { user } = renderPage();
    await waitForCreatePermission();

    await user.click(await screen.findByRole('checkbox', { name: 'Select image.png' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select photo.png' }));

    rightClickBackground();

    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('2 items selected')).toBeInTheDocument();

    // Order is the point: what acts on the selection comes before what creates
    // something new.
    expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Move',
      'Delete',
      'New folder',
      'File upload',
      'File upload from URL',
    ]);
  });

  it('leaves the background menu to the creation actions once the selection is cleared', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    const { user } = renderPage();
    await waitForCreatePermission();

    const checkbox = await screen.findByRole('checkbox', { name: 'Select image.png' });
    await user.click(checkbox);
    await user.click(checkbox);

    rightClickBackground();

    const menu = within(await screen.findByRole('menu'));
    expect(menu.queryByText(/item(s)? selected/)).not.toBeInTheDocument();
    expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'New folder',
      'File upload',
      'File upload from URL',
    ]);
  });

  it('stays shut without assets.create', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    render(<AssetsPage />, {
      initialEntries: ['/'],
      providerOptions: {
        permissions: (defaults: Array<{ action: string }>) =>
          defaults.filter((permission) => permission.action !== 'plugin::upload.assets.create'),
      },
    });
    await findHeading();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'New' })).not.toBeInTheDocument()
    );

    rightClickBackground();

    await waitFor(() => expect(screen.queryByRole('menuitem')).not.toBeInTheDocument());
  });
});

describe('AssetsPage RBAC gating', () => {
  const withoutCreate = {
    providerOptions: {
      permissions: (defaults: Array<{ action: string }>) =>
        defaults.filter((permission) => permission.action !== 'plugin::upload.assets.create'),
    },
  };

  it('shows the New menu with the default permissions', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    renderPage();
    await findHeading();
    await waitForCreatePermission();
  });

  it('hides the New menu without assets.create', async () => {
    respondWithAssets([createAsset(1, 'image.png')]);

    render(<AssetsPage />, { initialEntries: ['/'], ...withoutCreate });
    await findHeading();

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'New' })).not.toBeInTheDocument()
    );
  });

  it('hides the empty-state Add assets action without assets.create', async () => {
    respondWithAssets([]);
    respondWithFolders([]);

    render(<AssetsPage />, { initialEntries: ['/'], ...withoutCreate });

    expect(await screen.findByText('No assets yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add assets' })).not.toBeInTheDocument();
  });
});

describe('AssetsPage read-only items', () => {
  const reason = 'Central files are managed in the Control center.';

  it('keeps read-only items out of the selection and shows why they are locked', async () => {
    respondWithAssets([
      { ...createAsset(1, 'central.png'), readOnly: true, readOnlyReason: reason },
      createAsset(2, 'own.png'),
    ]);
    respondWithFolders([]);

    renderPage();

    expect(await screen.findByRole('checkbox', { name: 'Select central.png' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Select own.png' })).toBeEnabled();
    expect(screen.getByRole('img', { name: reason })).toBeInTheDocument();

    // It still opens, so it is neither dimmed nor announced as unavailable
    // eslint-disable-next-line testing-library/no-node-access
    const card = screen.getByText('central.png').closest('[data-native-context-menu]');
    expect(card).toHaveStyle({ opacity: '1' });
    expect(card).not.toHaveAttribute('aria-disabled');
  });

  it('acts on a read-only item alone when it is right-clicked, without changing it', async () => {
    respondWithAssets([
      { ...createAsset(1, 'central.png'), readOnly: true, readOnlyReason: reason },
      createAsset(2, 'own.png'),
    ]);
    respondWithFolders([]);

    const { user } = renderPage();
    await user.click(await screen.findByRole('checkbox', { name: 'Select own.png' }));

    // eslint-disable-next-line testing-library/no-node-access
    const card = screen.getByText('central.png').closest('[data-native-context-menu]');
    fireEvent.contextMenu(card!, { clientX: 20, clientY: 20 });

    expect(await screen.findByRole('menuitem', { name: 'Download media' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    // The menu is about the read-only item, so the other one leaves the selection
    expect(screen.getByRole('checkbox', { name: 'Select own.png' })).not.toBeChecked();
  });

  afterEach(() => {
    mockUploadFiles = null;
  });

  const respondWithReadOnlyFolder = () =>
    server.use(
      http.get('*/upload/folders/:id', () =>
        HttpResponse.json({
          data: { ...createFolder(1, 'Central'), readOnly: true, readOnlyReason: reason },
        })
      )
    );

  // Lets `useRBAC` commit the permissions, which would show what the test expects hidden
  const settlePermissions = () =>
    act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

  it('leaves the browser menu alone on a read-only file the role can only update, and keeps the selection', async () => {
    respondWithAssets([
      { ...createAsset(1, 'central.png'), readOnly: true, readOnlyReason: reason },
      createAsset(2, 'own.png'),
    ]);
    respondWithFolders([]);

    const { user } = render(<AssetsPage />, {
      initialEntries: ['/'],
      providerOptions: {
        permissions: (defaults: Array<{ action: string }>) =>
          defaults.filter(
            (permission) =>
              !['plugin::upload.assets.copy-link', 'plugin::upload.assets.download'].includes(
                permission.action
              )
          ),
      },
    });
    await user.click(await screen.findByRole('checkbox', { name: 'Select own.png' }));

    // eslint-disable-next-line testing-library/no-node-access
    const card = screen.getByText('central.png').closest('[data-native-context-menu]');

    // `true` means nothing called `preventDefault`: the browser's own menu opens
    expect(fireEvent.contextMenu(card!, { clientX: 20, clientY: 20 })).toBe(true);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select own.png' })).toBeChecked();
  });

  describe('in the table', () => {
    beforeEach(() => {
      window.localStorage.setItem('STRAPI_UPLOAD_LIBRARY_VIEW', '1');
    });

    afterEach(() => {
      window.localStorage.removeItem('STRAPI_UPLOAD_LIBRARY_VIEW');
    });

    it('locks the checkboxes of read-only files and folders, and select-all skips them', async () => {
      respondWithAssets([
        { ...createAsset(1, 'central.png'), readOnly: true, readOnlyReason: reason },
        createAsset(2, 'own.png'),
      ]);
      respondWithFolders([
        { ...createFolder(1, 'Brand'), readOnly: true, readOnlyReason: reason },
        createFolder(2, 'Campaigns'),
      ]);

      const { user } = renderPage();

      expect(await screen.findByRole('checkbox', { name: 'Select central.png' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Select Brand' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Select Campaigns' })).toBeEnabled();

      await user.click(screen.getByRole('checkbox', { name: 'Select all' }));

      expect(screen.getByRole('checkbox', { name: 'Select own.png' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select Campaigns' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select central.png' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Select Brand' })).not.toBeChecked();
    });
  });

  it('locks the checkbox of a read-only folder card in the grid', async () => {
    respondWithAssets([]);
    respondWithFolders([
      { ...createFolder(1, 'Brand'), readOnly: true, readOnlyReason: reason },
      createFolder(2, 'Campaigns'),
    ]);

    renderPage();

    expect(await screen.findByRole('checkbox', { name: 'Select Brand' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Select Campaigns' })).toBeEnabled();
  });

  it('offers no create menu on the background and no add button in an empty read-only folder', async () => {
    respondWithAssets([]);
    respondWithFolders([]);
    respondWithReadOnlyFolder();

    renderPage('?folder=1');

    expect(await screen.findByLabelText(reason)).toBeInTheDocument();
    await settlePermissions();

    expect(screen.queryByRole('button', { name: 'Add assets' })).not.toBeInTheDocument();

    // eslint-disable-next-line testing-library/no-node-access
    const column = document.querySelector('[data-strapi-main-content]');
    fireEvent.contextMenu(column!, { clientX: 200, clientY: 300 });

    expect(screen.queryByRole('menuitem', { name: 'New folder' })).not.toBeInTheDocument();
  });

  it('uploads nothing from the hidden file input in a read-only folder', async () => {
    respondWithAssets([]);
    respondWithFolders([]);
    respondWithReadOnlyFolder();
    mockUploadFiles = jest.fn(() => ({ unwrap: () => Promise.resolve([]) }));

    const { user } = renderPage('?folder=1');

    expect(await screen.findByLabelText(reason)).toBeInTheDocument();
    await settlePermissions();

    // The input stays in the tab order even with the New menu hidden
    // eslint-disable-next-line testing-library/no-node-access
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new globalThis.File(['x'], 'new.png', { type: 'image/png' }));
    await settlePermissions();

    expect(mockUploadFiles).not.toHaveBeenCalled();
  });

  it('says why files dropped from the desktop upload nothing in a read-only folder', async () => {
    mockUploadFiles = jest.fn(() => ({ unwrap: () => Promise.resolve([]) }));
    respondWithAssets([]);
    respondWithFolders([]);
    respondWithReadOnlyFolder();

    renderPage('?folder=1');

    expect(await screen.findByLabelText(reason)).toBeInTheDocument();
    await settlePermissions();

    fireEvent.drop(screen.getByTestId('assets-dropzone'), {
      dataTransfer: {
        files: [new globalThis.File(['x'], 'new.png', { type: 'image/png' })],
        types: ['Files'],
      },
    });

    expect(await screen.findByText(reason, { selector: 'p, span, div' })).toBeInTheDocument();
    expect(mockUploadFiles).not.toHaveBeenCalled();
  });

  it('offers no upload or new folder in a read-only folder, and says why', async () => {
    respondWithAssets([]);
    respondWithFolders([]);
    server.use(
      http.get('*/upload/folders/:id', () =>
        HttpResponse.json({
          data: {
            id: 1,
            name: 'Central',
            pathId: 1,
            path: '/1',
            parent: null,
            readOnly: true,
            readOnlyReason: reason,
          },
        })
      )
    );

    renderPage('?folder=1');

    expect(await screen.findByLabelText(reason)).toBeInTheDocument();
    // Let `useRBAC` commit `assets.create`, which would show the New menu
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(screen.queryByRole('button', { name: 'New' })).not.toBeInTheDocument();
  });
});

describe('AssetsPage plugin toolbar filters', () => {
  type ToolbarFilterProps = { value: string; onChange: (value: string) => void };

  /** Loads its spaces like a plugin would: empty and loading at first */
  let resolveSpaces: () => void = () => {};
  const SpaceFilter = (props: ToolbarFilterProps) => {
    const [options, setOptions] = React.useState<Array<{ label: string; value: string }>>([]);
    const [isLoading, setIsLoading] = React.useState(true);

    React.useEffect(() => {
      resolveSpaces = () => {
        setOptions([
          { label: 'France', value: 'france' },
          { label: 'R&D', value: 'r&d' },
        ]);
        setIsLoading(false);
      };
    }, []);

    return (
      <SettingsListToolbarSelect
        {...props}
        label="Space"
        placeholder="All spaces"
        options={options}
        isLoading={isLoading}
      />
    );
  };

  const TeamFilter = (props: ToolbarFilterProps) => (
    <SettingsListToolbarSelect
      {...props}
      label="Team"
      placeholder="All teams"
      options={[{ label: 'Blue', value: 'blue' }]}
    />
  );

  const SPACE = { placement: 'toolbar', pluginId: 'spaces', name: 'space', Component: SpaceFilter };
  const TEAM = { placement: 'toolbar', pluginId: 'teams', name: 'team', Component: TeamFilter };

  /** What plugins adding these toolbar filters would register */
  const addFilters =
    (...filters: unknown[]) =>
    (name: string, value: unknown) =>
      name === HOOKS.INJECT_IN_FILTERS ? { displayedFilters: filters } : value;

  /** The `plugins` params of every list request, by endpoint */
  const captureListRequests = (assets: File[] = [createAsset(1, 'kitten.png')]) => {
    const requests: Record<'files' | 'folders', Array<Record<string, string>>> = {
      files: [],
      folders: [],
    };
    const pluginParams = (url: string) =>
      Object.fromEntries(
        [...new URL(url).searchParams].filter(([key]) => key.startsWith('plugins'))
      );

    server.use(
      http.get('*/upload/files', ({ request }) => {
        // The header's item count ignores the list filters, as for the core filters
        if (new URL(request.url).searchParams.get('pageSize') !== '1') {
          requests.files.push(pluginParams(request.url));
        }

        return HttpResponse.json({
          results: assets,
          pagination: { page: 1, pageSize: 20, pageCount: 1, total: assets.length },
        });
      }),
      http.get('*/upload/folders', ({ request }) => {
        requests.folders.push(pluginParams(request.url));

        return HttpResponse.json({ data: [] });
      })
    );

    return requests;
  };

  const renderWithFilters = (search: string, ...filters: unknown[]) =>
    render(
      <>
        <AssetsPage />
        <LocationProbe />
      </>,
      {
        initialEntries: [`/${search}`],
        providerOptions: { runHookWaterfall: addFilters(...filters) },
      }
    );

  const decodedSearch = () =>
    decodeURIComponent(screen.getByTestId('location-search').textContent ?? '');

  it('shows no filter and sends no plugins param without a plugin', async () => {
    const requests = captureListRequests();

    renderPage('?plugins[spaces][space]=france');

    expect(await screen.findByText('kitten.png')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Space' })).not.toBeInTheDocument();
    expect(requests.files.at(-1)).toEqual({});
    expect(requests.folders.at(-1)).toEqual({});
  });

  it('sends the picked value with the files and folders requests', async () => {
    const requests = captureListRequests();
    const { user } = renderWithFilters('', SPACE);

    act(() => resolveSpaces());
    await user.click(await screen.findByRole('combobox', { name: 'Space' }));
    await user.click(await screen.findByRole('option', { name: 'R&D' }));

    await waitFor(() => {
      expect(requests.files.at(-1)).toEqual({ 'plugins[spaces][space]': 'r&d' });
    });
    expect(requests.folders.at(-1)).toEqual({ 'plugins[spaces][space]': 'r&d' });
    expect(decodedSearch()).toBe('?plugins[spaces][space]=r&d');
  });

  it('keeps a value from a link while the options load, then clears it if no option has it', async () => {
    const requests = captureListRequests();

    renderWithFilters('?plugins[spaces][space]=gone', SPACE);

    await waitFor(() => {
      expect(requests.files.at(-1)).toEqual({ 'plugins[spaces][space]': 'gone' });
    });
    expect(decodedSearch()).toBe('?plugins[spaces][space]=gone');

    act(() => resolveSpaces());

    await waitFor(() => {
      expect(decodedSearch()).toBe('');
    });
    await waitFor(() => {
      expect(requests.files.at(-1)).toEqual({});
    });
  });

  it('sends the values of two plugins, encoded, and only those of registered filters', async () => {
    const requests = captureListRequests();

    renderWithFilters(
      '?plugins[spaces][space]=a%26b%25c&plugins[teams][team]=blue&plugins[other][x]=y',
      SPACE,
      TEAM
    );

    await waitFor(() => {
      expect(requests.files.at(-1)).toEqual({
        'plugins[spaces][space]': 'a&b%c',
        'plugins[teams][team]': 'blue',
      });
    });
    expect(requests.folders.at(-1)).toEqual({
      'plugins[spaces][space]': 'a&b%c',
      'plugins[teams][team]': 'blue',
    });
  });

  it('keeps the first of two filters with the same plugin id and name', async () => {
    captureListRequests();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    renderWithFilters('', TEAM, { ...TEAM, Component: SpaceFilter });

    expect(await screen.findAllByRole('combobox', { name: 'Team' })).toHaveLength(1);
    expect(screen.queryByRole('combobox', { name: 'Space' })).not.toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('skipped a second filter for `plugins[teams][team]`')
    );
    warn.mockRestore();
  });

  it('accepts names that start with a digit or a dash', async () => {
    captureListRequests();

    renderWithFilters('', { ...TEAM, name: '1team' }, { ...TEAM, name: '-team' });

    expect(await screen.findAllByRole('combobox', { name: 'Team' })).toHaveLength(2);
  });

  it('skips entries that are not toolbar filters, with a warning', async () => {
    const requests = captureListRequests();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    renderWithFilters(
      '?plugins[spaces][space]=france',
      null,
      'space',
      { ...SPACE, placement: 'popover' },
      { ...SPACE, pluginId: 7 },
      { ...SPACE, name: '' },
      { ...SPACE, Component: 'SpaceFilter' },
      { ...SPACE, Component: {} },
      { ...SPACE, name: '0' },
      { ...SPACE, pluginId: 'a&b' },
      TEAM
    );

    expect(await screen.findByRole('combobox', { name: 'Team' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Space' })).not.toBeInTheDocument();
    expect(requests.files.at(-1)).toEqual({});
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('skipped an entry that is not a toolbar filter'),
      { ...SPACE, name: '0' }
    );
    warn.mockRestore();
  });

  it('clears the toolbar filters with the other filters when nothing matches', async () => {
    captureListRequests([]);
    const { user } = renderWithFilters('?plugins[teams][team]=blue&filters=type:is:picture', TEAM);

    await user.click(await screen.findByRole('button', { name: 'Clear filters' }));

    await waitFor(() => {
      expect(screen.getByTestId('location-search')).toHaveTextContent(/^$/);
    });
  });

  it('adds the filter once when the handler pushes into the filters it gets', async () => {
    captureListRequests();
    // A new name each run, so dropping repeated names can't hide a leak between runs
    let runs = 0;
    const pushTeamFilter = (name: string, value: unknown) => {
      if (name === HOOKS.INJECT_IN_FILTERS) {
        runs += 1;
        (value as { displayedFilters: unknown[] }).displayedFilters.push({
          ...TEAM,
          name: `team${runs}`,
        });
      }

      return value;
    };
    const renderPushing = () =>
      render(<AssetsPage />, { providerOptions: { runHookWaterfall: pushTeamFilter } });

    renderPushing().unmount();
    renderPushing();

    expect(await screen.findAllByRole('combobox', { name: 'Team' })).toHaveLength(1);
  });

  it('renders the page without filters when a handler returns nothing', async () => {
    captureListRequests();

    render(<AssetsPage />, {
      initialEntries: ['/?plugins[teams][team]=blue'],
      providerOptions: {
        runHookWaterfall: (name: string, value: unknown) =>
          name === HOOKS.INJECT_IN_FILTERS ? undefined : value,
      },
    });

    expect(await screen.findByText('kitten.png')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('shows the filtered empty state when only a toolbar filter filters the list', async () => {
    captureListRequests([]);
    const { user } = renderWithFilters('?plugins[teams][team]=blue', TEAM);

    expect(await screen.findByText('No items matched current filters')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(await screen.findByText('No assets yet')).toBeInTheDocument();
  });
});
