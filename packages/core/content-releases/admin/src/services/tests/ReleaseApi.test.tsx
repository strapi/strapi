import * as React from 'react';

import { adminApi } from '@strapi/admin/strapi-admin';
import { unstable_useDocumentActions as useDocumentActions } from '@strapi/content-manager/strapi-admin';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { useGetReleaseActionsQuery, usePublishReleaseMutation } from '../release';

const MODEL = 'api::article.article';

const ReleaseEntries = () => {
  useGetReleaseActionsQuery({ releaseId: '1' });

  return null;
};

const EntryActions = () => {
  const { publish, unpublish } = useDocumentActions();
  const entry = { collectionType: 'collection-types', model: MODEL, documentId: 'article-1' };

  return (
    <>
      <button type="button" onClick={() => publish(entry, { title: 'Fixed title' })}>
        Publish entry
      </button>
      <button type="button" onClick={() => unpublish(entry)}>
        Unpublish entry
      </button>
    </>
  );
};

/**
 * The Content Manager injects the query of its UID field in the shared API, but doesn't export it
 */
const { getAvailability } = adminApi.endpoints as unknown as {
  getAvailability: {
    useQuery: (args: object) => { data?: { isAvailable: boolean } };
  };
};

const SlugAvailability = () => {
  const { data } = getAvailability.useQuery({
    contentTypeUID: MODEL,
    field: 'slug',
    value: 'first-post',
    params: {},
  });

  return data ? <p>{data.isAvailable ? 'Available' : 'Unavailable'}</p> : null;
};

const ReleaseAndEntryPages = () => {
  const [isEntryOpen, setIsEntryOpen] = React.useState(true);
  const [publishRelease, { isSuccess }] = usePublishReleaseMutation();

  return (
    <>
      <button type="button" onClick={() => setIsEntryOpen((isOpen) => !isOpen)}>
        Toggle entry
      </button>
      <button type="button" onClick={() => publishRelease({ id: '1' })}>
        Publish release
      </button>
      {isSuccess && <p>Release published</p>}
      {isEntryOpen && <SlugAvailability />}
    </>
  );
};

describe('release service', () => {
  it.each(['Publish entry', 'Unpublish entry'])(
    "refreshes a release's entries after %s in the Content Manager",
    async (button) => {
      let actionsRequests = 0;
      server.use(
        http.get('/content-releases/:releaseId/actions', () => {
          actionsRequests += 1;

          return HttpResponse.json({
            data: {},
            meta: {
              pagination: { page: 1, pageSize: 10, total: 0, pageCount: 0 },
              contentTypes: {},
              components: {},
            },
          });
        }),
        // A wildcard: the "::" of the uid would read as path parameters
        http.post('/content-manager/collection-types/*', () =>
          HttpResponse.json({ data: { documentId: 'article-1' }, meta: {} })
        )
      );

      const { user } = render(
        <>
          <ReleaseEntries />
          <EntryActions />
        </>
      );

      await waitFor(() => expect(actionsRequests).toBe(1));

      await user.click(screen.getByRole('button', { name: button }));

      // Readiness changes with the entry: the release page must not show the cached one
      await waitFor(() => expect(actionsRequests).toBe(2));
    }
  );

  it('checks again if a slug is available after a release is published', async () => {
    let isReleasePublished = false;
    server.use(
      http.post('/content-manager/uid/check-availability', () =>
        HttpResponse.json({ isAvailable: isReleasePublished, suggestion: null })
      ),
      http.post('/content-releases/:releaseId/publish', () => {
        isReleasePublished = true;

        return HttpResponse.json({ data: { id: 1 }, meta: {} });
      })
    );

    const { user } = render(<ReleaseAndEntryPages />);
    await screen.findByText('Unavailable');

    // Leaves the entry, publishes the release that frees the slug, then comes back
    await user.click(screen.getByRole('button', { name: 'Toggle entry' }));
    await user.click(screen.getByRole('button', { name: 'Publish release' }));
    await screen.findByText('Release published');
    await user.click(screen.getByRole('button', { name: 'Toggle entry' }));

    expect(await screen.findByText('Available')).toBeInTheDocument();
  });
});
