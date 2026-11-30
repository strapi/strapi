import { render, screen, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import { ProtectedEditViewPage } from '../EditViewPage';

/**
 * Header and Panels pull in document actions registered by plugins, which are not part of
 * what is under test here (the form and its initial errors).
 */
jest.mock('../components/Header', () => ({
  Header: () => null,
}));

jest.mock('../components/Panels', () => ({
  ...jest.requireActual('../components/Panels'),
  Panels: () => null,
  ActionsPanelContent: () => null,
}));

const MODEL = 'api::thing.thing';
const DOCUMENT_ID = 'thing-1';

const contentType = {
  uid: MODEL,
  isDisplayed: true,
  apiID: 'thing',
  kind: 'collectionType',
  info: { displayName: 'Thing', singularName: 'thing', pluralName: 'things' },
  options: { draftAndPublish: true },
  pluginOptions: {},
  attributes: {
    id: { type: 'string' },
    documentId: { type: 'string' },
    title: { type: 'string', required: true },
    createdAt: { type: 'datetime' },
    updatedAt: { type: 'datetime' },
    publishedAt: { type: 'datetime' },
  },
};

const configuration = {
  contentType: {
    uid: MODEL,
    settings: {
      bulkable: true,
      filterable: true,
      searchable: true,
      pageSize: 10,
      mainField: 'title',
      defaultSortBy: 'title',
      defaultSortOrder: 'ASC',
    },
    metadatas: {
      title: {
        edit: { label: 'title', description: '', placeholder: '', visible: true, editable: true },
        list: { label: 'title', searchable: true, sortable: true },
      },
    },
    layouts: {
      list: ['title'],
      edit: [[{ name: 'title', size: 6 }]],
    },
  },
  components: {},
};

const permissions = ['read', 'update', 'publish'].map((action) => ({
  id: action,
  action: `plugin::content-manager.explorer.${action}`,
  subject: MODEL,
  properties: action === 'publish' ? {} : { fields: ['title'] },
  conditions: [],
  actionParameters: {},
}));

const renderEditView = (state?: Record<string, unknown>) =>
  render(
    <Routes>
      <Route
        path="/content-manager/:collectionType/:slug/:id"
        element={<ProtectedEditViewPage />}
      />
    </Routes>,
    {
      initialEntries: [
        { pathname: `/content-manager/collection-types/${MODEL}/${DOCUMENT_ID}`, state },
      ],
      providerOptions: { permissions },
    }
  );

describe('EditViewPage', () => {
  beforeEach(() => {
    server.use(
      http.get('/content-manager/init', () =>
        HttpResponse.json({ data: { components: [], contentTypes: [contentType] } })
      ),
      // the model uid contains `::`, which msw would read as path params, so match it as one
      http.get('/content-manager/content-types/:model/configuration', () =>
        HttpResponse.json({ data: configuration })
      ),
      http.get('/content-manager/collection-types/:model/:id', () =>
        HttpResponse.json({
          data: {
            id: 1,
            documentId: DOCUMENT_ID,
            title: '',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            publishedAt: null,
            status: 'draft',
          },
          meta: { availableLocales: [], availableStatus: [] },
        })
      )
    );
  });

  it('shows publish validation errors straight away when navigated to with forceValidation', async () => {
    renderEditView({ forceValidation: true });

    await screen.findByRole('textbox', { name: /title/ });

    expect(screen.getByText('This value is required.')).toBeInTheDocument();
  });

  it('keeps forceValidation when a locale saved by an earlier visit is restored into the URL', async () => {
    window.localStorage.setItem(
      'STRAPI_LOCALE',
      JSON.stringify({ plugins: { i18n: { locale: 'en' } } })
    );

    renderEditView({ forceValidation: true });

    await screen.findByRole('textbox', { name: /title/ });

    expect(screen.getByText('This value is required.')).toBeInTheDocument();
  });

  it('does not show validation errors initially without forceValidation', async () => {
    renderEditView();

    await screen.findByRole('textbox', { name: /title/ });

    expect(screen.queryByText('This value is required.')).not.toBeInTheDocument();
  });
});

describe('EditViewPage | a single type nobody created yet', () => {
  const SINGLE_TYPE = 'api::homepage.homepage';

  const singleTypePermissions = (actions: string[], conditions: string[] = []) =>
    actions.map((action) => ({
      id: action,
      action: `plugin::content-manager.explorer.${action}`,
      subject: SINGLE_TYPE,
      properties: { fields: ['title'] },
      conditions: action === 'create' ? conditions : [],
      actionParameters: {},
    }));

  const renderSingleType = (actions: string[], createConditions?: string[]) =>
    render(
      <Routes>
        <Route path="/content-manager/:collectionType/:slug" element={<ProtectedEditViewPage />} />
      </Routes>,
      {
        initialEntries: [`/content-manager/single-types/${SINGLE_TYPE}`],
        // replaces the default test permissions, which can create this single type
        providerOptions: { permissions: () => singleTypePermissions(actions, createConditions) },
      }
    );

  beforeEach(() => {
    server.use(
      http.get('/content-manager/init', () =>
        HttpResponse.json({
          data: {
            components: [],
            contentTypes: [
              {
                ...contentType,
                uid: SINGLE_TYPE,
                apiID: 'homepage',
                kind: 'singleType',
                info: {
                  displayName: 'Homepage',
                  singularName: 'homepage',
                  pluralName: 'homepages',
                },
              },
            ],
          },
        })
      ),
      http.get('/content-manager/content-types/:model/configuration', () =>
        HttpResponse.json({
          data: {
            ...configuration,
            contentType: { ...configuration.contentType, uid: SINGLE_TYPE },
          },
        })
      ),
      http.get('/content-manager/single-types/:model', () =>
        HttpResponse.json(
          { data: null, error: { status: 404, name: 'NotFoundError', message: 'Not Found' } },
          { status: 404 }
        )
      )
    );
  });

  it('tells a user who cannot create it that it has not been created, instead of a form', async () => {
    renderSingleType(['read', 'update']);

    expect(await screen.findByText('This entry has not been created yet.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /title/ })).not.toBeInTheDocument();
  });

  it('opens the form for a user who can create it, as before', async () => {
    renderSingleType(['read', 'create', 'update']);

    expect(await screen.findByRole('textbox', { name: /title/ })).toBeInTheDocument();
    expect(screen.queryByText('This entry has not been created yet.')).not.toBeInTheDocument();
  });

  it('opens the form for a user whose create permission does not apply here, as before', async () => {
    // A create permission the current context does not allow (here a condition; in the app, also
    // another locale through the i18n RBAC middleware), which the server still counts
    server.use(
      http.post('/admin/permissions/check', async ({ request }) => {
        const { permissions } = (await request.json()) as { permissions: unknown[] };

        return HttpResponse.json({ data: permissions.map(() => false) });
      })
    );

    renderSingleType(['read', 'create', 'update'], ['admin::is-creator']);

    expect(await screen.findByRole('tab', { name: /draft/i })).toBeInTheDocument();
    expect(screen.queryByText('This entry has not been created yet.')).not.toBeInTheDocument();
  });

  it('opens the form for a user who can create it only in another locale', async () => {
    // The i18n RBAC middleware leaves only the current locale's permissions to the checks
    server.use(
      http.post('/admin/permissions/check', async ({ request }) => {
        const { permissions } = (await request.json()) as { permissions: unknown[] };

        return HttpResponse.json({ data: permissions.map(() => false) });
      })
    );

    render(
      <Routes>
        <Route path="/content-manager/:collectionType/:slug" element={<ProtectedEditViewPage />} />
      </Routes>,
      {
        initialEntries: [`/content-manager/single-types/${SINGLE_TYPE}?plugins[i18n][locale]=en`],
        providerOptions: {
          permissions: () => [
            ...singleTypePermissions(['read', 'update']),
            {
              ...singleTypePermissions(['create'])[0],
              properties: { fields: ['title'], locales: ['fr'] },
            },
          ],
        },
      }
    );

    expect(await screen.findByRole('tab', { name: /draft/i })).toBeInTheDocument();
    expect(screen.queryByText('This entry has not been created yet.')).not.toBeInTheDocument();
  });

  it('shows the empty state when the create permission covers no field, as the server ignores it', async () => {
    render(
      <Routes>
        <Route path="/content-manager/:collectionType/:slug" element={<ProtectedEditViewPage />} />
      </Routes>,
      {
        initialEntries: [`/content-manager/single-types/${SINGLE_TYPE}`],
        providerOptions: {
          permissions: () => [
            ...singleTypePermissions(['read']),
            { ...singleTypePermissions(['create'])[0], properties: { fields: [] } },
          ],
        },
      }
    );

    expect(await screen.findByText('This entry has not been created yet.')).toBeInTheDocument();
  });
});
