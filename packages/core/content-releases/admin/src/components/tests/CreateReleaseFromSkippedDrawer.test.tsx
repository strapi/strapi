import * as React from 'react';

import { fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import {
  COLLAPSED_ENTRIES_COUNT,
  MAX_LOADED_SKIPPED_ENTRIES,
  CreateReleaseFromSkippedDrawer,
} from '../CreateReleaseFromSkippedDrawer';

import type { unstable_FormFieldsProps } from '@strapi/admin/strapi-admin';
import type { RenderOptions } from '@strapi/admin/strapi-admin/test';

const skippedAction = (id: number, title: string, type: 'publish' | 'unpublish' = 'publish') => ({
  id,
  type,
  entryDocumentId: `doc-${id}`,
  entry: { id, documentId: `doc-${id}` },
  contentType: { uid: 'api::article.article', displayName: 'Article', mainFieldValue: title },
  locale: { code: 'en', name: 'English (en)' },
  status: 'draft',
  isEntryValid: true,
  outcome: 'skipped_invalid',
  reason: null,
});

const mockSkippedEntries = (
  actions: ReturnType<typeof skippedAction>[],
  total = actions.length
) => {
  server.use(
    http.get('/content-releases/:releaseId/actions', ({ request }) => {
      expect(new URL(request.url).searchParams.get('filter')).toBe('skipped');

      return HttpResponse.json({
        data: { Article: actions },
        meta: {
          pagination: { page: 1, pageSize: 100, total, pageCount: 1 },
          contentTypes: {},
          components: {},
        },
      });
    }),
    http.get('/content-releases/settings', () =>
      HttpResponse.json({ data: { defaultTimezone: null } })
    )
  );
};

// Answers each page like the API, and records the page sizes asked for. `failFullList` fails any
// request past the first page.
const mockPagedSkippedEntries = (count: number, { failFullList = false } = {}) => {
  const actions = Array.from({ length: count }, (_, index) =>
    skippedAction(index + 1, `Entry ${index + 1}`)
  );
  const pageSizes: number[] = [];
  server.use(
    http.get('/content-releases/:releaseId/actions', ({ request }) => {
      const pageSize = Number(new URL(request.url).searchParams.get('pageSize'));
      pageSizes.push(pageSize);

      if (failFullList && pageSize > 100) {
        return HttpResponse.json(
          { data: null, error: { status: 500, name: 'ApplicationError', message: 'Server error' } },
          { status: 500 }
        );
      }

      return HttpResponse.json({
        data: { Article: actions.slice(0, pageSize) },
        meta: {
          pagination: { page: 1, pageSize, total: count, pageCount: Math.ceil(count / pageSize) },
          contentTypes: {},
          components: {},
        },
      });
    }),
    http.get('/content-releases/settings', () =>
      HttpResponse.json({ data: { defaultTimezone: null } })
    )
  );

  return { actions, pageSizes };
};

const NOT_ALL_LISTED = "Not every entry could be listed, so entries can't be removed.";

const captureCreateRequest = () => {
  const requestBody = jest.fn();

  server.use(
    http.post('/content-releases/:releaseId/create-from-skipped-entries', async ({ request }) => {
      requestBody(await request.json());

      return HttpResponse.json({ data: { id: 42, name: 'Autumn campaign - skipped entries' } });
    })
  );

  return requestBody;
};

const renderDrawer = (options?: RenderOptions) =>
  render(
    <CreateReleaseFromSkippedDrawer
      release={{ id: 1, name: 'Autumn campaign' }}
      open
      onClose={jest.fn()}
    />,
    options
  );

/** A plugin field that shows the release the new one starts from */
const SpaceField = ({ entityId, copyOf }: unstable_FormFieldsProps) => (
  <p>{`Space field of ${entityId ?? 'new'}, copy of ${copyOf ?? 'nothing'}`}</p>
);

describe('CreateReleaseFromSkippedDrawer', () => {
  it('lists the skipped entries and defaults to releasing the ready ones', async () => {
    mockSkippedEntries([
      skippedAction(1, 'Spring sale'),
      skippedAction(2, 'Summer sale', 'unpublish'),
    ]);

    renderDrawer();

    expect(await screen.findByText('2 entries carried over')).toBeInTheDocument();
    expect(screen.getByText('Spring sale')).toBeInTheDocument();
    expect(screen.getByText('Unpublish')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Release name' })).toHaveValue(
      'Autumn campaign - skipped entries'
    );
    expect(screen.getByRole('radio', { name: 'Release all ready items' })).toBeChecked();
  });

  it('gives a plugin field the source release', async () => {
    const formFields = {
      get: (form: string) =>
        form === 'release' ? [{ pluginId: 'spaces', Component: SpaceField }] : [],
      replaces: () => false,
    } as unknown as NonNullable<NonNullable<RenderOptions['providerOptions']>['formFields']>;

    renderDrawer({ providerOptions: { formFields } });

    expect(await screen.findByText('Space field of new, copy of 1')).toBeInTheDocument();
  });

  it('leaves the date empty for the user to pick', async () => {
    mockSkippedEntries([skippedAction(1, 'Spring sale')]);

    renderDrawer();

    await screen.findByText('1 entry carried over');
    expect(screen.getByRole('combobox', { name: 'Date' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Time' })).toHaveValue('');
  });

  it('collapses long lists behind "Show more"', async () => {
    const count = COLLAPSED_ENTRIES_COUNT + 1;
    mockSkippedEntries(
      Array.from({ length: count }, (_, index) => skippedAction(index + 1, `Entry ${index + 1}`))
    );

    const { user } = renderDrawer();

    await screen.findByText(`${count} entries carried over`);
    expect(screen.getByText(`Entry ${COLLAPSED_ENTRIES_COUNT}`)).toBeInTheDocument();
    expect(screen.queryByText(`Entry ${count}`)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show more' }));

    expect(screen.getByText(`Entry ${count}`)).toBeInTheDocument();
  });

  it('carries over every skipped entry when none is removed', async () => {
    mockSkippedEntries([skippedAction(1, 'Spring sale'), skippedAction(2, 'Summer sale')]);
    const requestBody = captureCreateRequest();

    const { user } = renderDrawer();

    await screen.findByText('2 entries carried over');
    await user.click(screen.getByRole('checkbox', { name: "I don't have a release date yet" }));
    fireEvent.click(screen.getByRole('button', { name: 'Create release' }));

    await waitFor(() => expect(requestBody).toHaveBeenCalled());
    expect(requestBody).toHaveBeenCalledWith({
      name: 'Autumn campaign - skipped entries',
      scheduledAt: null,
      timezone: null,
      releaseCondition: 'allow_partial',
    });
  });

  it('only carries over the entries left in the list', async () => {
    mockSkippedEntries([skippedAction(1, 'Spring sale'), skippedAction(2, 'Summer sale')]);
    const requestBody = captureCreateRequest();

    const { user } = renderDrawer();

    await screen.findByText('2 entries carried over');
    await user.click(screen.getByRole('button', { name: 'Remove Spring sale' }));
    expect(screen.getByText('1 entry carried over')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: "I don't have a release date yet" }));
    await user.click(screen.getByRole('radio', { name: 'Require every entry to be ready' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create release' }));

    await waitFor(() => expect(requestBody).toHaveBeenCalled());
    expect(requestBody).toHaveBeenCalledWith(
      expect.objectContaining({ actionIds: [2], releaseCondition: 'all_or_nothing' })
    );
  });

  it('lists every skipped entry again when reopened after removing one', async () => {
    mockSkippedEntries([skippedAction(1, 'Spring sale'), skippedAction(2, 'Summer sale')]);

    // The details page keeps the panel mounted and toggles `open`
    const DrawerOnPage = () => {
      const [open, setOpen] = React.useState(true);

      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open panel
          </button>
          <CreateReleaseFromSkippedDrawer
            release={{ id: 1, name: 'Autumn campaign' }}
            open={open}
            onClose={() => setOpen(false)}
          />
        </>
      );
    };

    const { user } = render(<DrawerOnPage />);

    await screen.findByText('2 entries carried over');
    await user.click(screen.getByRole('button', { name: 'Remove Spring sale' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Open panel' }));

    expect(await screen.findByText('2 entries carried over')).toBeInTheDocument();
    expect(screen.getByText('Spring sale')).toBeInTheDocument();
  });

  it("doesn't let entries be removed when some skipped entries weren't loaded", async () => {
    mockSkippedEntries([skippedAction(1, 'Spring sale'), skippedAction(2, 'Summer sale')], 150);

    renderDrawer();

    await screen.findByText('150 entries carried over');
    expect(screen.getByRole('button', { name: 'Remove Spring sale' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByText(NOT_ALL_LISTED)).toBeInTheDocument();
  });

  it('loads, lists and lets remove every skipped entry past the first page', async () => {
    const count = 109;
    const { actions, pageSizes } = mockPagedSkippedEntries(count);
    const requestBody = captureCreateRequest();

    const { user } = renderDrawer();

    await screen.findByText(`${count} entries carried over`);
    expect(pageSizes).toEqual([100, count]);
    expect(screen.queryByText(NOT_ALL_LISTED)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByText(`Entry ${count}`)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: `Remove Entry ${count}` }));
    expect(screen.getByText(`${count - 1} entries carried over`)).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: "I don't have a release date yet" }));
    fireEvent.click(screen.getByRole('button', { name: 'Create release' }));

    await waitFor(() => expect(requestBody).toHaveBeenCalled());
    expect(requestBody).toHaveBeenCalledWith(
      expect.objectContaining({
        actionIds: actions.slice(0, count - 1).map((action) => action.id),
      })
    );
  });

  it.each([
    ['the full list fails to load', 109, { failFullList: true }, [100, 109]],
    ['there are too many to load', MAX_LOADED_SKIPPED_ENTRIES + 1, {}, [100]],
  ])(
    'still creates the release from every skipped entry when %s',
    async (_, count, options, expectedPageSizes) => {
      const { pageSizes } = mockPagedSkippedEntries(count, options);
      const requestBody = captureCreateRequest();

      const { user } = renderDrawer();

      await screen.findByText(`${count.toLocaleString('en')} entries carried over`);
      await waitFor(() => expect(pageSizes).toEqual(expectedPageSizes));
      expect(screen.queryByText('Server error')).not.toBeInTheDocument();
      expect(screen.getByText(NOT_ALL_LISTED)).toBeInTheDocument();
      expect(screen.getByText('Entry 1')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove Entry 1' })).toHaveAttribute(
        'aria-disabled',
        'true'
      );

      await user.click(screen.getByRole('checkbox', { name: "I don't have a release date yet" }));
      const createButton = screen.getByRole('button', { name: 'Create release' });
      expect(createButton).toBeEnabled();
      fireEvent.click(createButton);

      // No ids: the server carries over every skipped entry
      await waitFor(() => expect(requestBody).toHaveBeenCalled());
      expect(requestBody.mock.calls[0][0]).not.toHaveProperty('actionIds');
    }
  );

  it("explains that the skipped entries couldn't be loaded", async () => {
    server.use(
      http.get('/content-releases/:releaseId/actions', () =>
        HttpResponse.json(
          { data: null, error: { status: 500, name: 'ApplicationError', message: 'Server error' } },
          { status: 500 }
        )
      ),
      http.get('/content-releases/settings', () =>
        HttpResponse.json({ data: { defaultTimezone: null } })
      )
    );

    renderDrawer();

    expect(await screen.findByText('Server error')).toBeInTheDocument();
    expect(screen.queryByText(/carried over/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create release' })).toBeDisabled();
  });
});
