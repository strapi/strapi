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
  useStrapiApp: (_name: string, selector: (state: unknown) => unknown) =>
    selector({
      getPlugin: () => ({
        apis: { forms: { mutateContentTypeSchema: (contentType: unknown) => contentType } },
      }),
    }),
}));

// The real watcher polls until the server restarts, which never happens here
jest.mock('../useServerRestartWatcher', () => ({
  useServerRestartWatcher: () => () => Promise.resolve(),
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
  // This package has no global MSW setup; scope the mock server to this file.
  beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
  afterEach(() => {
    server.resetHandlers();
    mockTrackUsage.mockClear();
  });
  afterAll(() => server.close());

  const save = async (updateSchemaStatus: number) => {
    const { user } = setup(updateSchemaStatus);
    await user.click(await screen.findByRole('button', { name: 'add' }));
    await user.click(screen.getByRole('button', { name: 'save' }));
    await screen.findByText('saved:true');
  };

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
