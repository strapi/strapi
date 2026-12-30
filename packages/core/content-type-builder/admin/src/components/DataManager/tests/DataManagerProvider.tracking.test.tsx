import * as React from 'react';

import { adminApi } from '@strapi/admin/strapi-admin';
import {
  defaultTestStoreConfig,
  render,
  screen,
  server,
  waitFor,
} from '@strapi/admin/strapi-admin/test';
import { http, HttpResponse } from 'msw';

import { CTBSessionProvider } from '../../CTBSession/CTBSessionProvider';
import { FormModalNavigationProvider } from '../../FormModalNavigation/FormModalNavigationProvider';
import DataManagerProvider from '../DataManagerProvider';
import { reducer } from '../reducer';
import { useDataManager } from '../useDataManager';

const mockTrackUsage = jest.fn();
const mockToggleNotification = jest.fn();
const mockWatchRestart = jest.fn(() => Promise.resolve());

// In the app, @strapi/content-manager adds these tags, which a successful save invalidates
adminApi.enhanceEndpoints({
  addTagTypes: [
    'InitialData',
    'ContentTypesConfiguration',
    'ContentTypeSettings',
    'ComponentConfiguration',
    'Document',
  ],
});

jest.mock('../../CTBSession/ctbSession', () => ({
  ...jest.requireActual('../../CTBSession/ctbSession'),
  useCTBTracking: () => ({ trackUsage: mockTrackUsage }),
}));

// The provider reads the registered plugin's form API to build the request
jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useNotification: () => ({ toggleNotification: mockToggleNotification }),
  useStrapiApp: (_name: string, selector: (state: unknown) => unknown) =>
    selector({
      getPlugin: () => ({
        apis: { forms: { mutateContentTypeSchema: (contentType: unknown) => contentType } },
      }),
    }),
}));

// The real watcher polls until the server restarts, which never happens here
jest.mock('../useServerRestartWatcher', () => ({
  useServerRestartWatcher: () => mockWatchRestart,
}));

const UID = 'api::article.article';

const articleSchema = {
  uid: UID,
  modelType: 'contentType',
  kind: 'collectionType',
  modelName: 'article',
  globalId: 'Article',
  visible: true,
  restrictRelationsTo: null,
  info: { displayName: 'Article', singularName: 'article', pluralName: 'articles' },
  options: {},
  attributes: [{ name: 'title', type: 'string' }],
};

const mockServer = (updateSchemaStatus: number) => {
  server.use(
    http.get('/content-type-builder/schema', () =>
      HttpResponse.json({
        data: {
          contentTypes: { [UID]: articleSchema },
          components: {},
          settings: { renameMigrations: { attributes: 'never' } },
        },
      })
    ),
    http.get('/content-type-builder/reserved-names', () =>
      HttpResponse.json({ models: [], attributes: [] })
    ),
    http.post('/content-type-builder/update-schema', () =>
      updateSchemaStatus === 200
        ? HttpResponse.json({})
        : HttpResponse.json({ error: 'refused' }, { status: updateSchemaStatus })
    )
  );
};

const Harness = () => {
  const { addAttribute, saveSchema, isLoading, isSaving } = useDataManager();
  const [saved, setSaved] = React.useState(false);

  if (isLoading) {
    return <p>loading</p>;
  }

  return (
    <div>
      <button
        type="button"
        onClick={() =>
          addAttribute({
            forTarget: 'contentType',
            targetUid: UID,
            attributeToSet: { name: 'summary', type: 'string' },
          })
        }
      >
        add
      </button>
      <button
        type="button"
        onClick={async () => {
          await saveSchema();
          setSaved(true);
        }}
      >
        save
      </button>
      <p>saved:{String(saved && !isSaving)}</p>
    </div>
  );
};

const setup = (updateSchemaStatus: number) => {
  mockServer(updateSchemaStatus);

  const base = defaultTestStoreConfig();

  return render(
    <CTBSessionProvider>
      <FormModalNavigationProvider>
        <DataManagerProvider>
          <Harness />
        </DataManagerProvider>
      </FormModalNavigationProvider>
    </CTBSessionProvider>,
    {
      providerOptions: {
        storeConfig: {
          ...base,
          reducer: { ...base.reducer, 'content-type-builder_dataManagerProvider': reducer },
        },
      },
    }
  );
};

const didUpdateCalls = () =>
  mockTrackUsage.mock.calls.filter(([event]) => event === 'didUpdateCTBSchema');

describe('CTB | DataManagerProvider | didUpdateCTBSchema', () => {
  const spies: Array<{ mockRestore(): void }> = [];

  // This package has no global MSW setup; scope the mock server to this file.
  beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
  afterEach(() => {
    server.resetHandlers();
    mockTrackUsage.mockClear();
    mockToggleNotification.mockClear();
    mockWatchRestart.mockReset().mockResolvedValue(undefined);
    for (const spy of spies.splice(0).reverse()) {
      spy.mockRestore();
    }
  });
  afterAll(() => server.close());

  const save = async (updateSchemaStatus: number, failure?: Error | Response) => {
    const { user } = setup(updateSchemaStatus);
    await user.click(await screen.findByRole('button', { name: 'add' }));

    // Override only the save request, after the initial schema has loaded.
    if (failure) {
      const fetch = jest.spyOn(global, 'fetch');
      spies.push(fetch);
      if (failure instanceof Response) {
        fetch.mockResolvedValueOnce(failure);
      } else {
        fetch.mockRejectedValueOnce(failure);
      }
    }

    await user.click(screen.getByRole('button', { name: 'save' }));
    await screen.findByText('saved:true');
  };

  const network =
    'Could not confirm the save. Check your connection and make sure Strapi is running.';
  const generic = 'An error occurred';

  it.each<[string, Error | Response, string]>([
    ['Chromium', new TypeError('Failed to fetch'), network],
    ['Firefox', new TypeError('NetworkError when attempting to fetch resource.'), network],
    ['WebKit', new TypeError('Load failed'), network],
    ['cancelled request', new DOMException('Aborted', 'AbortError'), generic],
    ['request timeout', new DOMException('Timed out', 'TimeoutError'), generic],
    ['malformed error body', new Response('null', { status: 422 }), generic],
    [
      'validation',
      HttpResponse.json({ error: { message: 'Failed to fetch' } }, { status: 400 }),
      generic,
    ],
  ])('shows one save notification for %s', async (_case, failure, message) => {
    spies.push(jest.spyOn(console, 'error').mockImplementation(() => {}));
    await save(200, failure);

    expect(mockToggleNotification).toHaveBeenCalledTimes(1);
    expect(mockToggleNotification).toHaveBeenCalledWith({ type: 'danger', message });
    expect(mockWatchRestart).not.toHaveBeenCalled();
    expect(didUpdateCalls()[0][1]).toMatchObject({ success: false });
  });

  it('keeps restart failures separate from save request failures', async () => {
    spies.push(jest.spyOn(console, 'error').mockImplementation(() => {}));
    mockWatchRestart.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await save(200);

    expect(mockWatchRestart).toHaveBeenCalledTimes(1);
    expect(mockToggleNotification).toHaveBeenCalledWith({ type: 'danger', message: generic });
  });

  it('sends one event with success false when the save fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await save(400);

      await waitFor(() => expect(didUpdateCalls()).toHaveLength(1));
      expect(didUpdateCalls()[0][1]).toMatchObject({ success: false });
    } finally {
      consoleError.mockRestore();
    }
  });

  it('sends one event with success true when the save succeeds', async () => {
    await save(200);

    await waitFor(() => expect(didUpdateCalls()).toHaveLength(1));
    expect(didUpdateCalls()[0][1]).toMatchObject({ success: true });
  });
});
