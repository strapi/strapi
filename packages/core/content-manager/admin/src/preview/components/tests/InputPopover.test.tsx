import { act, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { ReactEditor } from 'slate-react';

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
  content: [
    { type: 'paragraph', children: [{ type: 'text', text: 'Intro' }] },
    { type: 'code', language: 'plaintext', children: [{ type: 'text', text: 'const a = 1;' }] },
    {
      type: 'paragraph',
      children: [
        { type: 'text', text: 'Read ' },
        {
          type: 'link',
          url: '#docs',
          rel: '',
          target: '',
          children: [{ type: 'text', text: 'the docs' }],
        },
        { type: 'text', text: '' },
      ],
    },
  ],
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
            metadatas: {
              content: {
                edit: {
                  label: 'content',
                  description: '',
                  placeholder: '',
                  visible: true,
                  editable: true,
                },
                list: { label: 'content', searchable: false, sortable: false },
              },
            },
            // The side editor shows this layout when advanced preview is on
            layouts: { list: [], edit: [[{ name: 'content', size: 12 }]] },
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
const postFieldFocusIntent = async (path: string, type: string, blockIndex?: number) => {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: new URL(PREVIEW_URL).origin,
        data: {
          type: INTERNAL_EVENTS.STRAPI_FIELD_FOCUS_INTENT,
          payload: {
            path: `path=${path}&type=${type}&documentId=doc&model=${MODEL}`,
            position: { width: 10, height: 10, top: 0, left: 0 },
            blockIndex,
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

// A read-only blocks editor has no textbox role, so find it as the Slate editor in the popover
const doubleClickBlocks = async (blockIndex?: number) => {
  await postFieldFocusIntent('content', 'blocks', blockIndex);

  return waitFor(() => {
    const editor = screen.getByRole('dialog').querySelector('[data-slate-editor]');
    expect(editor).not.toBeNull();
    return editor;
  });
};

const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

describe('<InputPopover />', () => {
  beforeAll(() => {
    // jsdom's Range lacks getBoundingClientRect, which Slate needs when the popover selects a block
    Range.prototype.getBoundingClientRect = () => ({}) as DOMRect;
    // jsdom cannot focus a contenteditable, so report the editor as focused, as a browser does
    jest.spyOn(ReactEditor, 'isFocused').mockReturnValue(true);
  });

  afterAll(() => {
    Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    jest.restoreAllMocks();
  });

  it('disables a field the user cannot update and lets them edit an allowed sibling', async () => {
    const { user } = await renderPreview(['title']);

    expect(await doubleClick('description')).toBeDisabled();
    await user.type(await doubleClick('title'), ' changed');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  });

  it('opens the field disabled and keeps Save off when the user can read the type but not update it', async () => {
    const { user } = await renderPreview(null);

    const input = await doubleClick('title');
    expect(input).toBeDisabled();
    await user.type(input, ' changed');

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(input).toHaveValue('Hello');
  });

  it.each([
    ['dz.0.title', ['dz']],
    ['sections.0.title', ['sections.title']],
  ])('keeps %s editable when the user can update it', async (path, updateFields) => {
    await renderPreview(updateFields);

    expect(await doubleClick(path)).toBeEnabled();
  });

  it('opens a blocks field read-only when the user cannot update it', async () => {
    await renderPreview(['title']);

    expect(await doubleClickBlocks()).toHaveAttribute('contenteditable', 'false');
  });

  it('opens no code language select or link editor in a read-only blocks field', async () => {
    const { user } = await renderPreview(['title']);

    // Block 1 is the code block: the popover selects it
    await doubleClickBlocks(1);
    expect(screen.queryByLabelText('Select a language')).not.toBeInTheDocument();

    await user.click(screen.getByText('the docs'));
    expect(screen.queryByRole('textbox', { name: 'Link' })).not.toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('keeps a blocks field read-only in the side editor when the user cannot update it', async () => {
    const { isEnabled } = window.strapi.features;
    window.strapi.features.isEnabled = (feature?: string) => feature === 'cms-advanced-preview';

    try {
      const { user } = await renderPreview(['title']);

      // The code language select reads the same disabled flag, but jsdom cannot focus the editor to show it
      const editor = (await screen.findByText('const a = 1;')).closest('[data-slate-editor]');
      expect(editor).toHaveAttribute('contenteditable', 'false');

      await user.click(screen.getByText('the docs'));
      expect(screen.queryByRole('textbox', { name: 'Link' })).not.toBeInTheDocument();
    } finally {
      window.strapi.features.isEnabled = isEnabled;
    }
  });

  it('keeps a blocks field editable when the user can update it', async () => {
    await renderPreview(['content']);

    expect(await doubleClickBlocks(1)).toHaveAttribute('contenteditable', 'true');
    expect(await screen.findByLabelText('Select a language')).toBeInTheDocument();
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
