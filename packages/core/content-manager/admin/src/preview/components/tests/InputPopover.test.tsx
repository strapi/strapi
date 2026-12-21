import { act, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import { PublishAction, UpdateAction } from '../../../pages/EditView/components/DocumentActions';
import { defaultBlocksStore } from '../../../pages/EditView/components/FormInputs/BlocksInput/DefaultBlocksStore';
import { ProtectedPreviewPage } from '../../pages/Preview';
import { INTERNAL_EVENTS } from '../../utils/constants';

import type { Permission } from '@strapi/admin/strapi-admin';

// The test app registers no plugin, so give the page the content-manager document actions and blocks
jest.mock('@strapi/admin/strapi-admin', () => {
  const actual = jest.requireActual('@strapi/admin/strapi-admin');

  return {
    ...actual,
    useStrapiApp: (name: string, selector: (state: Record<string, unknown>) => unknown) =>
      actual.useStrapiApp(name, (state: Record<string, unknown>) =>
        selector({
          ...state,
          plugins: {
            'content-manager': {
              apis: {
                getDocumentActions: () => [PublishAction, UpdateAction],
                getRichTextBlocks: () => defaultBlocksStore,
              },
            },
          },
          getPlugin: () => ({ getInjectedComponents: () => [] }),
        })
      ),
  };
});

// The page's focus trap throws while the page loads, as nothing is focusable yet
jest.mock('@strapi/design-system', () => ({
  ...jest.requireActual('@strapi/design-system'),
  FocusTrap: ({ children }: { children: React.ReactNode }) => children,
}));

const MODEL = 'api::article.article';
const PREVIEW_URL = 'http://localhost:3000/preview';

const contentType = {
  uid: MODEL,
  isDisplayed: true,
  apiID: 'article',
  kind: 'collectionType',
  info: { displayName: 'Article', singularName: 'article', pluralName: 'articles' },
  options: { draftAndPublish: false },
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    description: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    content: { type: 'blocks', pluginOptions: { i18n: { localized: true } } },
    seo: { type: 'component', component: 'shared.seo', repeatable: false },
    sections: {
      type: 'component',
      component: 'shared.section',
      repeatable: true,
      pluginOptions: { i18n: { localized: true } },
    },
    dz: {
      type: 'dynamiczone',
      components: ['shared.section'],
      pluginOptions: { i18n: { localized: true } },
    },
  },
};

const components = [
  {
    uid: 'shared.seo',
    category: 'shared',
    isDisplayed: true,
    apiID: 'seo',
    info: { displayName: 'Seo' },
    attributes: { metaTitle: { type: 'string' }, metaDescription: { type: 'string' } },
  },
  {
    uid: 'shared.section',
    category: 'shared',
    isDisplayed: true,
    apiID: 'section',
    info: { displayName: 'Section' },
    attributes: { title: { type: 'string' } },
  },
];

const entry = {
  id: 1,
  documentId: 'doc',
  locale: 'en',
  title: 'Hello',
  sections: [{ id: 2 }],
  dz: [{ id: 3, __component: 'shared.section' }],
};

const ALL_FIELDS = [
  'title',
  'description',
  'content',
  'seo.metaTitle',
  'seo.metaDescription',
  'sections.title',
  'dz',
];

const permission = (action: string, fields: string[]): Permission => ({
  id: action,
  action: `plugin::content-manager.explorer.${action}`,
  actionParameters: {},
  subject: MODEL,
  properties: { fields },
  conditions: [],
});

const renderPreview = async (updateFields: string[] | null, locale = 'en') => {
  const permissions = [permission('read', ALL_FIELDS)];
  if (updateFields) {
    permissions.push(permission('update', updateFields));
  }

  server.use(
    http.get('/content-manager/init', () =>
      HttpResponse.json({ data: { contentTypes: [contentType], components } })
    ),
    http.get('/content-manager/content-types/:model/configuration', () =>
      HttpResponse.json({
        data: {
          contentType: {
            uid: MODEL,
            settings: { mainField: 'title' },
            metadatas: {},
            layouts: { list: [], edit: [] },
          },
          components: {},
        },
      })
    ),
    http.get('/content-manager/preview/url/:model', () =>
      HttpResponse.json({ data: { url: PREVIEW_URL } })
    ),
    http.get('/content-manager/collection-types/:model/:id', () =>
      HttpResponse.json({
        data: { ...entry, locale },
        // The default locale has an entry, so a secondary locale locks shared fields
        meta: { availableLocales: [{ locale: 'en' }], availableStatus: [], defaultLocale: 'en' },
      })
    )
  );

  const result = render(
    <Routes>
      <Route
        path="/content-manager/:collectionType/:slug/:id/preview"
        element={<ProtectedPreviewPage />}
      />
    </Routes>,
    {
      initialEntries: [
        `/content-manager/collection-types/${MODEL}/doc/preview?plugins[i18n][locale]=${locale}`,
      ],
      providerOptions: { permissions: () => permissions },
    }
  );

  await screen.findByRole('button', { name: 'Save' });

  return result;
};

// What the preview script posts when the user double-clicks content in the iframe
const postFieldFocusIntent = async (path: string, type: string) => {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: new URL(PREVIEW_URL).origin,
        data: {
          type: INTERNAL_EVENTS.STRAPI_FIELD_FOCUS_INTENT,
          payload: {
            path: `path=${path}&type=${type}&documentId=doc&model=${MODEL}`,
            position: { width: 10, height: 10, top: 0, left: 0 },
          },
        },
      })
    );
  });
};

const doubleClick = async (path: string) => {
  await postFieldFocusIntent(path, 'string');

  return screen.findByRole('textbox', { name: path });
};

// A read-only blocks editor has no textbox role, so find it as the Slate editor
const doubleClickBlocks = async () => {
  await postFieldFocusIntent('content', 'blocks');

  return waitFor(() => {
    const editor = document.querySelector('[data-slate-editor]');
    expect(editor).not.toBeNull();
    return editor;
  });
};

describe('<InputPopover />', () => {
  it('opens the field disabled when the user can read the type but not update it', async () => {
    await renderPreview(null);

    expect(await doubleClick('title')).toBeDisabled();
  });

  it('disables a field the user cannot update and keeps an allowed sibling editable', async () => {
    await renderPreview(['title']);

    expect(await doubleClick('description')).toBeDisabled();
    expect(await doubleClick('title')).toBeEnabled();
  });

  it('keeps Save off when the user can read the type but not update it', async () => {
    const { user } = await renderPreview(null);

    const input = await doubleClick('title');
    await user.type(input, ' changed');

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(input).toHaveValue('Hello');
  });

  it('turns Save on when the user edits a field they can update', async () => {
    const { user } = await renderPreview(['title']);

    await user.type(await doubleClick('title'), ' changed');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  });

  it('keeps dz.0.title editable when the user can update the dynamic zone', async () => {
    await renderPreview(['dz']);

    expect(await doubleClick('dz.0.title')).toBeEnabled();
  });

  it('opens a blocks field read-only when the user cannot update it', async () => {
    await renderPreview(['title']);

    expect(await doubleClickBlocks()).toHaveAttribute('contenteditable', 'false');
  });

  it('keeps a blocks field editable when the user can update it', async () => {
    await renderPreview(['content']);

    expect(await doubleClickBlocks()).toHaveAttribute('contenteditable', 'true');
  });

  it.each([
    ['seo.metaDescription', ['seo.metaTitle']],
    ['sections.0.title', ['title']],
    ['dz.0.title', ['title']],
  ])('disables %s when the user cannot update it', async (path, updateFields) => {
    await renderPreview(updateFields);

    expect(await doubleClick(path)).toBeDisabled();
  });

  it('keeps a field of a non-localized component editable in the default locale', async () => {
    await renderPreview(ALL_FIELDS, 'en');

    expect(await doubleClick('seo.metaTitle')).toBeEnabled();
  });

  it('locks a field of a non-localized component in another locale', async () => {
    await renderPreview(ALL_FIELDS, 'fr');

    expect(await doubleClick('seo.metaTitle')).toBeDisabled();
  });
});
