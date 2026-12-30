import { within } from '@testing-library/react';
import { render, screen, server, waitFor } from '@tests/utils';
import { delay, http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';

import { DocumentActionsMenu } from '../../../EditView/components/DocumentActions';
import { CloneAction, CloneAllLocalesAction } from '../CloneActions';

import type { DocumentActionComponent, DocumentActionProps } from '../../../../content-manager';
import type { Document } from '../../../../hooks/useDocument';
import type { Schema } from '@strapi/types';

const MODEL = 'api::article.article';
const ALL_LOCALES_URL = '/content-manager/collection-types/:model/auto-clone/:sourceId/all-locales';

let mockCanCreate = true;
let mockAttributes: Record<string, Schema.Attribute.AnyAttribute> = {};

jest.mock('../../../../features/DocumentRBAC', () => ({
  useDocumentRBAC: (_name: string, selector: (state: { canCreate: boolean }) => unknown) =>
    selector({ canCreate: mockCanCreate }),
}));

jest.mock('../../../../hooks/useContentTypeSchema', () => ({
  useContentTypeSchema: () => ({ schema: { attributes: mockAttributes }, components: {} }),
}));

const LOCALES = [
  { id: 1, code: 'en', name: 'English (en)', isDefault: true },
  { id: 2, code: 'fr', name: 'French (fr)', isDefault: false },
  { id: 3, code: 'it', name: 'Italian (it)', isDefault: false },
  { id: 4, code: 'de', name: 'German (de)', isDefault: false },
  { id: 5, code: 'es', name: 'Spanish (es)', isDefault: false },
  { id: 6, code: 'pt', name: 'Portuguese (pt)', isDefault: false },
];

const createPermission = (locales?: string[]) => ({
  id: 'create',
  action: 'plugin::content-manager.explorer.create',
  subject: MODEL,
  properties: locales ? { fields: ['title'], locales } : { fields: ['title'] },
  conditions: [],
  actionParameters: {},
});

/**
 * A list row in `locale`, that also exists in `otherLocales`.
 */
const createRow = (locale: string, otherLocales: string[] = []) =>
  ({
    id: 1,
    documentId: 'doc-1',
    locale,
    localizations: otherLocales.map((other, index) => ({ id: index + 2, locale: other })),
  }) as unknown as Document;

const EditAction: DocumentActionComponent = () => ({ label: 'Edit', position: 'table-row' });

const DeleteAction: DocumentActionComponent = () => ({
  label: 'Delete entry',
  position: 'table-row',
  variant: 'danger',
});

const RowMenu = ({ document }: { document: Document }) => {
  const props: DocumentActionProps = {
    activeTab: null,
    collectionType: 'collection-types',
    document,
    documentId: document.documentId,
    model: MODEL,
  };
  const actions = [EditAction, CloneAction, CloneAllLocalesAction, DeleteAction].flatMap(
    (action, index) => {
      const description = action(props);

      return description ? [{ ...description, id: String(index) }] : [];
    }
  );

  return <DocumentActionsMenu actions={actions} label="Row actions" />;
};

const LocationDisplay = () => {
  const { pathname, search } = useLocation();

  return <output aria-label="location">{decodeURIComponent(`${pathname}${search}`)}</output>;
};

const renderRowMenu = (document: Document, permissions = [createPermission()]) =>
  render(
    <Routes>
      <Route path="/content-manager">
        <Route
          path=":collectionType/:slug"
          element={
            <>
              <RowMenu document={document} />
              <LocationDisplay />
            </>
          }
        />
        <Route path="*" element={<LocationDisplay />} />
      </Route>
    </Routes>,
    {
      initialEntries: [`/content-manager/collection-types/${MODEL}?plugins[i18n][locale]=en`],
      providerOptions: { permissions: () => permissions },
    }
  );

const openAllLocalesDialog = async (user: ReturnType<typeof render>['user']) => {
  await user.click(await screen.findByRole('button', { name: 'Row actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Duplicate entry (all locales)' }));

  return screen.findByRole('alertdialog', { name: 'Duplicate in all locales?' });
};

const getMenuItems = () => {
  const menu = screen.getByRole('menu');

  // eslint-disable-next-line testing-library/no-node-access
  return Array.from(menu.querySelectorAll('[role="menuitem"], [role="separator"]')).map((item) =>
    item.getAttribute('role') === 'separator' ? '---' : item.textContent
  );
};

describe('Duplicate actions', () => {
  beforeEach(() => {
    mockCanCreate = true;
    mockAttributes = { title: { type: 'string' } };
    server.use(http.get('/i18n/locales', () => HttpResponse.json(LOCALES)));
  });

  it('offers a single "Duplicate" for an entry in one locale', async () => {
    const { user } = renderRowMenu(createRow('en'));

    await user.click(await screen.findByRole('button', { name: 'Row actions' }));

    expect(getMenuItems()).toEqual(['Edit', '---', 'Duplicate', '---', 'Delete entry']);
  });

  it('disables "Duplicate" while the entry does not exist in the current locale', async () => {
    const { user } = renderRowMenu({} as Document);

    await user.click(await screen.findByRole('button', { name: 'Row actions' }));

    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
  });

  it('offers to duplicate the current locale or all the locales of an entry', async () => {
    const { user } = renderRowMenu(createRow('en', ['fr']));

    await user.click(await screen.findByRole('button', { name: 'Row actions' }));

    expect(
      await screen.findByRole('menuitem', { name: 'Duplicate entry (English (en))' })
    ).toBeInTheDocument();
    expect(getMenuItems()).toEqual([
      'Edit',
      '---',
      'Duplicate entry (English (en))',
      'Duplicate entry (all locales)',
      '---',
      'Delete entry',
    ]);
  });

  it('duplicates every locale and opens the duplicate in the current locale', async () => {
    const requests: URL[] = [];
    server.use(
      http.post(ALL_LOCALES_URL, ({ request }) => {
        requests.push(new URL(request.url));

        return HttpResponse.json({
          data: { id: 4, documentId: 'doc-2', locale: 'en' },
          meta: { clonedLocales: ['en', 'fr', 'it'], skippedLocales: [] },
        });
      })
    );
    const { user } = renderRowMenu(createRow('en', ['fr', 'it']));

    const dialog = await openAllLocalesDialog(user);

    expect(
      within(dialog).getByText(
        'The entry will be duplicated in 3 locales. All duplicates are drafts.'
      )
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));

    expect(
      await screen.findByText('Entry duplicated in 3 locales. All duplicates are drafts.')
    ).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent(
      `/content-manager/collection-types/${MODEL}/doc-2?plugins[i18n][locale]=en`
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].pathname).toBe(
      `/content-manager/collection-types/${MODEL}/auto-clone/doc-1/all-locales`
    );
    expect(requests[0].searchParams.get('locale')).toBe('en');
  });

  it('says which locales are skipped because the user cannot create them', async () => {
    server.use(
      http.post(ALL_LOCALES_URL, () =>
        HttpResponse.json({
          data: { id: 4, documentId: 'doc-2', locale: 'en' },
          meta: { clonedLocales: ['en', 'fr'], skippedLocales: ['it'] },
        })
      )
    );
    const { user } = renderRowMenu(createRow('en', ['fr', 'it']), [createPermission(['en', 'fr'])]);

    const dialog = await openAllLocalesDialog(user);

    expect(
      within(dialog).getByText(
        'The entry will be duplicated in 2 locales. All duplicates are drafts.'
      )
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText(
        'Italian (it) will be skipped. You do not have permission to create it.'
      )
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));

    expect(
      await screen.findByText(
        'Entry duplicated in 2 locales. Italian (it) was skipped: you do not have permission to create it.'
      )
    ).toBeInTheDocument();
  });

  it('lists many skipped locales on demand', async () => {
    const { user } = renderRowMenu(createRow('en', ['fr', 'it', 'de', 'es', 'pt']), [
      createPermission(['en', 'fr']),
    ]);

    const dialog = await openAllLocalesDialog(user);
    const showMore = await within(dialog).findByRole('button', { name: '+ 1 more' });

    expect(showMore).toHaveAttribute('aria-expanded', 'false');

    await user.click(showMore);

    const list = within(dialog).getByRole('list', { name: 'Skipped locales' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(['Italian (it)', 'German (de)', 'Spanish (es)', 'Portuguese (pt)']);
    const showLess = within(dialog).getByRole('button', { name: 'Show less' });
    expect(showLess).toHaveAttribute('aria-expanded', 'true');
    expect(showLess).toHaveFocus();

    await user.click(showLess);

    expect(within(dialog).getByRole('button', { name: '+ 1 more' })).toHaveFocus();
  });

  it('explains that the user cannot create any other locale', async () => {
    const { user } = renderRowMenu(createRow('en', ['fr']), [createPermission(['en'])]);

    const dialog = await openAllLocalesDialog(user);

    expect(
      within(dialog).getByText('You do not have permission to create any other locale.')
    ).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['Cancel']);
  });

  it('offers to duplicate the current locale on its own when a field has to be unique', async () => {
    mockAttributes = { title: { type: 'string' }, slug: { type: 'uid', targetField: 'title' } };
    const { user } = renderRowMenu(createRow('en', ['fr']));

    const dialog = await openAllLocalesDialog(user);

    expect(
      within(dialog).getByText(
        'This content type has a unique field (slug), so each locale has to be duplicated on its own.'
      )
    ).toBeInTheDocument();

    await user.click(await within(dialog).findByRole('button', { name: 'Duplicate English (en)' }));

    expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent(
      `/content-manager/collection-types/${MODEL}/clone/doc-1?plugins[i18n][locale]=en`
    );
  });

  it('offers to duplicate the current locale on its own when the server refuses a list', async () => {
    server.use(
      http.post(ALL_LOCALES_URL, () =>
        HttpResponse.json(
          {
            data: null,
            error: {
              status: 400,
              name: 'BadRequestError',
              message: 'Bad request',
              details: { prohibitedFields: [[['steps'], 'permission']] },
            },
          },
          { status: 400 }
        )
      )
    );
    const { user } = renderRowMenu(createRow('en', ['fr']));

    const dialog = await openAllLocalesDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));

    expect(
      await within(dialog).findByText(
        "Your permissions don't allow duplicating every field of this list (steps) in all locales, so each locale has to be duplicated on its own."
      )
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Duplicate English (en)' }));

    expect(screen.getByRole('status', { name: 'location' })).toHaveTextContent(
      `/content-manager/collection-types/${MODEL}/clone/doc-1?plugins[i18n][locale]=en`
    );
  });

  it('stays open and names the locale that could not be duplicated', async () => {
    server.use(
      http.post(ALL_LOCALES_URL, () =>
        HttpResponse.json(
          {
            data: null,
            error: {
              status: 400,
              name: 'ValidationError',
              message: 'Invalid value',
              details: { errors: [], locale: 'fr' },
            },
          },
          { status: 400 }
        )
      )
    );
    const { user } = renderRowMenu(createRow('en', ['fr']));

    const dialog = await openAllLocalesDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));

    expect(await within(dialog).findByText('Nothing was duplicated.')).toBeInTheDocument();
    expect(
      within(dialog).getByText('French (fr) could not be duplicated. Try again.')
    ).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('cannot be closed while it duplicates', async () => {
    server.use(
      http.post(ALL_LOCALES_URL, async () => {
        await delay('infinite');

        return HttpResponse.json({});
      })
    );
    const { user } = renderRowMenu(createRow('en', ['fr']));

    const dialog = await openAllLocalesDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));

    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    );
    await user.keyboard('{Escape}');

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});
