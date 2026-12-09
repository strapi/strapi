import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  databaseFromEnv,
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type Response,
  type TestApp,
} from '../../helpers';

/**
 * What the old test did with the Strapi of its process (document middleware, database failures,
 * pauses, the release and scheduling services, event listeners) runs in the server:
 * server/releases.js. The clock is frozen in the server and in this process (server/frozen-clock.js
 * and Vitest's fake `Date`), as `jest.useFakeTimers()` froze it for both.
 */

/** `ReleaseCondition` of `@strapi/content-releases` (`shared/constants`), which it doesn't export. */
type ReleaseCondition = 'all_or_nothing' | 'allow_partial';

const databaseClient = databaseFromEnv().client;

const productUID: UID.ContentType = 'api::product.product';
const categoryUID: UID.ContentType = 'api::category.category';
const articleUID: UID.ContentType = 'api::article.article';
const pageUID: UID.ContentType = 'api::page.page';
// Only used by the review-workflow stage tests, so the workflow they assign doesn't affect the others
const reviewItemUID: UID.ContentType = 'api::review-item.review-item';
// Only used by the unique-value tests: a `uid` field must be unique among published entries
const slugItemUID: UID.ContentType = 'api::slug-item.slug-item';
// Each locale of a document gets its own release action
const localizedItemUID: UID.ContentType = 'api::localized-item.localized-item';

const INVALID_PRODUCT_MESSAGE =
  'description must be a `string` type, but the final value was: `null`.';
// What a release action stores: the message without the value it ends with
const INVALID_PRODUCT_RECORDED_MESSAGE = 'description must be a `string` type';

// The suite's clock, frozen in the server and here
const FROZEN_AT = new Date('2024-01-01T00:00:00.000Z').getTime();

// The users of 'Create a release from skipped entries > permissions', one role each
const PERMISSION_USERS = {
  'create-only': ['plugin::content-releases.create'],
  'add-only': ['plugin::content-releases.create-action'],
  'create-and-add': ['plugin::content-releases.create', 'plugin::content-releases.create-action'],
};
const permissionUser = (name: keyof typeof PERMISSION_USERS) => ({
  email: `releases-${name}@strapi.io`,
  password: 'Testing123!',
  firstname: name,
  lastname: 'User',
  roles: [`releases-${name}`],
});

type Rq = (options: {
  url: string;
  method?: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

type FailureKind = 'publish' | 'database' | 'read';

let ctx: TestApp;
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'releases',
    scaffold(app) {
      const content = (
        singularName: string,
        pluralName: string,
        displayName: string,
        attributes: Record<string, Record<string, unknown>>,
        pluginOptions: Record<string, unknown> = {}
      ) =>
        scaffoldContentType(app, {
          singularName,
          pluralName,
          displayName,
          draftAndPublish: true,
          pluginOptions,
          attributes,
        });

      content('product', 'products', 'Product', {
        name: { type: 'string' },
        description: { type: 'string', required: true },
        // Checked at publish only: drafts skip unique and minimum length checks
        sku: { type: 'string', unique: true },
        code: { type: 'string', minLength: 3 },
      });
      content('category', 'categories', 'Category', { name: { type: 'string' } });
      content('article', 'articles', 'Article', {
        title: { type: 'string' },
        categories: { type: 'relation', relation: 'manyToMany', target: categoryUID },
      });
      content('page', 'pages', 'Page', {
        title: { type: 'string' },
        parent: {
          type: 'relation',
          relation: 'manyToOne',
          target: pageUID,
          inversedBy: 'children',
        },
        children: { type: 'relation', relation: 'oneToMany', target: pageUID, mappedBy: 'parent' },
      });
      content('review-item', 'review-items', 'Review Item', {
        name: { type: 'string' },
        // Checked at publish only: a draft can hold a code too short to publish
        code: { type: 'string', minLength: 3 },
      });
      content('slug-item', 'slug-items', 'Slug Item', {
        title: { type: 'string' },
        slug: { type: 'uid' },
      });
      content(
        'localized-item',
        'localized-items',
        'Localized Item',
        {
          name: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          // Drafts without it can't be published
          description: {
            type: 'string',
            required: true,
            pluginOptions: { i18n: { localized: true } },
          },
        },
        { i18n: { localized: true } }
      );

      scaffoldServerScript(app, path.join(__dirname, 'server/releases.js'));
      scaffoldServerScript(app, path.join(__dirname, 'server/frozen-clock.js'));
    },
    seed: {
      locales: [{ code: 'fr', name: 'French (fr)' }],
      adminRoles: Object.entries(PERMISSION_USERS).map(([name, actions]) => ({
        name: `releases-${name}`,
        code: `releases-${name}`,
        description: name,
        permissions: actions.map((action) => ({ action })),
      })),
      adminUsers: [
        SUPER_ADMIN,
        ...Object.keys(PERMISSION_USERS).map((name) =>
          permissionUser(name as keyof typeof PERMISSION_USERS)
        ),
      ],
      apiTokens: [{ name: 'full-access', type: 'full-access' }],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature('cms-content-releases', getServer, 'Content Releases API', () => {
  let rq: Rq;
  let rqContent: Rq;
  let validEntries: Array<Response['body']> = [];
  let invalidEntries: Array<Response['body']> = [];

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'releases', action, args);

  // The old suite's request helper: `{ url, method, body, qs }` in, `{ statusCode, body }` out.
  const asRq =
    (client: Client): Rq =>
    async ({ url, method = 'GET', body, qs }) => {
      const res = await client.request(url, { method, body, query: qs });
      return { statusCode: res.status, body: res.body };
    };

  // Publishing, publishing in the database or reading a document fails while it is listed
  const failures = {
    add: (kind: FailureKind, documentId: string) => run('addFailure', { kind, documentId }),
    delete: (kind: FailureKind, documentId: string) => run('removeFailure', { kind, documentId }),
  };

  // Sets the frozen clock, in the server and here
  const setSystemTime = async (now: number) => {
    vi.setSystemTime(now);
    await runInServer(ctx.server, 'frozen-clock', 'setSystemTime', { now });
  };

  // The payloads of an event since `watchEvents`, as `jest.fn().mock.calls` held them
  const watchEvents = async (name: string) => {
    await run('watchEvents', { name });
    const calls = async () =>
      (await run<Array<Response['body']>>('watchedEvents')).map((payload) => [payload]);
    return {
      calls,
      async stop() {
        await run('stopWatchingEvents');
      },
    };
  };

  const createRelease = async (params: Record<string, unknown> = {}) => {
    return rq({
      method: 'POST',
      url: '/content-releases/',
      body: {
        name: `Test Release ${Math.random().toString(36)}`,
        scheduledAt: null,
        ...params,
      },
    });
  };

  const createReleaseAction = async (
    releaseId: number,
    {
      contentType,
      entryDocumentId,
      type,
    }: { contentType: string; entryDocumentId: string; type: string }
  ) => {
    return rq({
      method: 'POST',
      url: `/content-releases/${releaseId}/actions`,
      body: {
        entryDocumentId,
        contentType,
        type,
      },
    });
  };

  // A release with one publish action, on the first valid product
  const createReleaseWithPublishAction = async () => {
    const release = (await createRelease()).body.data;
    const { documentId } = validEntries[0].data;
    const releaseAction = (
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: documentId,
        type: 'publish',
      })
    ).body.data;

    return { release, documentId, releaseAction };
  };

  const deleteAllReleases = async () => {
    // Released (frozen) releases can't be deleted and pile up across tests: only list the
    // pending ones, on a page large enough to hold them all
    const releases = await rq({
      method: 'GET',
      url: '/content-releases',
      qs: { filters: { releasedAt: { $notNull: false } }, pageSize: 100 },
    });

    await Promise.all(
      releases.body.data.map(async (release: { id: number }) => {
        await rq({
          method: 'DELETE',
          url: `/content-releases/${release.id}`,
        });
      })
    );
  };

  const createEntry = async (uid: string, data: Record<string, unknown>) => {
    const { body } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${uid}`,
      body: data,
    });

    return body;
  };

  // A fresh product per test, so publishing it doesn't leak into other tests
  const createProduct = async ({ valid }: { valid: boolean }): Promise<string> => {
    const { data } = await createEntry(productUID, {
      name: valid ? 'Valid product' : 'Invalid product',
      ...(valid && { description: 'Description' }),
    });

    return data.documentId;
  };

  const createReleaseWithActions = async (
    releaseCondition: ReleaseCondition,
    actions: { documentId: string; type?: 'publish' | 'unpublish'; contentType?: string }[]
  ) => {
    const release = (await createRelease({ releaseCondition })).body.data;

    // One at a time: a run handles the actions of a content type in the order they were added
    for (const { documentId, type = 'publish', contentType = productUID } of actions) {
      const res = await createReleaseAction(release.id, {
        contentType,
        entryDocumentId: documentId,
        type,
      });
      expect(res.statusCode).toBe(201);
    }

    return release;
  };

  const getRelease = async (id: number) => {
    const res = await rq({ method: 'GET', url: `/content-releases/${id}` });

    return res.body.data;
  };

  const hasPublishedVersion = async (uid: UID.ContentType, documentId: string) => {
    const published = await documents(ctx.server, uid, 'findOne', {
      documentId,
      status: 'published',
    });

    return published !== null;
  };

  const publishManually = (releaseId: number) => {
    return rq({ method: 'POST', url: `/content-releases/${releaseId}/publish` });
  };

  // What the scheduler's task runs when the release date is reached
  const runScheduled = (releaseId: number) => run<Response['body']>('runScheduled', { releaseId });

  // The release's actions as the admin reads them, by entry
  const getActionsByEntry = async (releaseId: number) => {
    const res = await rq({
      method: 'GET',
      url: `/content-releases/${releaseId}/actions`,
      qs: { pageSize: 100 },
    });
    expect(res.statusCode).toBe(200);

    return Object.fromEntries(
      Object.values(res.body.data)
        .flat()
        .map((action: Response['body']) => [action.entryDocumentId, action])
    );
  };

  // Some release-action changes land in the background (e.g. after an entry edit): poll for them
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (await check()) {
        return true;
      }

      await sleep(100);
    }

    return false;
  };

  // The release status update counts the release's actions: that count fails during `request`
  const withFailingStatusUpdate = async <T>(request: () => Promise<T>) => {
    await run('failNextActionQuery', { kind: 'count' });
    try {
      return await request();
    } finally {
      await run('failNextActionQuery', { kind: null });
    }
  };

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    rqContent = asRq(
      createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey })
    );

    await run('setup');

    // Freeze Date for scheduledAt checks. Leave the timer functions real so the
    // database pool and release cron can acquire connections and shut down.
    vi.useFakeTimers({ toFake: ['Date'] });
    await setSystemTime(FROZEN_AT);

    // Create products
    validEntries = await Promise.all([
      createEntry(productUID, { name: 'Product 1', description: 'Description' }),
      createEntry(productUID, { name: 'Product 2', description: 'Description' }),
      createEntry(productUID, { name: 'Product 3', description: 'Description' }),
      createEntry(productUID, { name: 'Product 4', description: 'Description' }),
      createEntry(productUID, { name: 'Invalid Product' }),
    ]);

    invalidEntries = [await createEntry(productUID, { name: 'Invalid Product' })];
  });

  beforeEach(async () => {
    await deleteAllReleases();
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  describe('Create Release', () => {
    test('Create a release', async () => {
      const res = await createRelease();

      expect(res.statusCode).toBe(201);
    });

    test('cannot create a release with the same name', async () => {
      const firstCreateRes = await createRelease();
      expect(firstCreateRes.statusCode).toBe(201);

      const releaseName = firstCreateRes.body.data.name;

      const secondCreateRes = await createRelease({ name: releaseName });

      expect(secondCreateRes.body.error.message).toBe(
        `Release with name ${releaseName} already exists`
      );
    });

    test('create a scheduled release', async () => {
      const res = await createRelease({
        scheduledAt: new Date('2024-10-10T00:00:00.000Z'),
        timezone: 'Europe/Madrid',
      });

      expect(res.statusCode).toBe(201);
    });

    test('cannot create a scheduled release with date in the past', async () => {
      const res = await createRelease({
        scheduledAt: new Date('2022-10-10T00:00:00.000Z'),
        timezone: 'Europe/Madrid',
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe('Scheduled at must be later than now');
    });

    test('defaults the release condition to all_or_nothing', async () => {
      const res = await createRelease();

      expect(res.statusCode).toBe(201);
      expect(res.body.data.releaseCondition).toBe('all_or_nothing');
    });

    test('create a release with an explicit release condition', async () => {
      const res = await createRelease({ releaseCondition: 'allow_partial' });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.releaseCondition).toBe('allow_partial');

      const findRes = await rq({ method: 'GET', url: `/content-releases/${res.body.data.id}` });
      expect(findRes.body.data.releaseCondition).toBe('allow_partial');
    });

    test.each(['publish_everything', null])(
      'cannot create a release with release condition %p',
      async (releaseCondition) => {
        const res = await rq({
          method: 'POST',
          url: '/content-releases/',
          body: { name: `Test Release ${Math.random().toString(36)}`, releaseCondition },
        });

        expect(res.statusCode).toBe(400);
      }
    );
  });

  describe('Create Release Actions', () => {
    test('Create a release action with valid status', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      expect(createActionRes.statusCode).toBe(201);
      expect(createActionRes.body.data.isEntryValid).toBe(true);
    });

    test('Create a release action with invalid status', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: invalidEntries[0].data.documentId,
        type: 'publish',
      });

      expect(createActionRes.statusCode).toBe(201);
      expect(createActionRes.body.data.isEntryValid).toBe(false);
    });

    test('an action whose release status update fails is not added', async () => {
      const release = (await createRelease()).body.data;
      const action = {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      };

      const failedRes = await withFailingStatusUpdate(() =>
        createReleaseAction(release.id, action)
      );
      expect(failedRes.statusCode).toBe(500);

      expect(await getActionsByEntry(release.id)).toEqual({});
      expect((await createReleaseAction(release.id, action)).statusCode).toBe(201);
    });

    test('cannot create an action with invalid contentTypeUid', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: 'invalid',
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      expect(createActionRes.statusCode).toBe(404);
      expect(createActionRes.body.error.message).toBe('No content type found for uid invalid');
    });

    test('throws an error when trying to add an entry that is already in the release', async () => {
      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      const firstCreateActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });
      expect(firstCreateActionRes.statusCode).toBe(201);

      const secondCreateActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      expect(secondCreateActionRes.statusCode).toBe(400);
      expect(secondCreateActionRes.body.error.message).toBe(
        `Entry with documentId ${validEntries[0].data.documentId} and contentType api::product.product already exists in release with id ${release.id}`
      );
    });
  });

  describe('Create Many Release Actions', () => {
    test('Create many release actions', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const res = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/actions/bulk`,
        body: [
          {
            entryDocumentId: validEntries[0].data.documentId,
            contentType: productUID,
            type: 'publish',
          },
          {
            entryDocumentId: validEntries[1].data.documentId,
            contentType: productUID,
            type: 'publish',
          },
        ],
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.meta.entriesAlreadyInRelease).toBe(0);
      expect(res.body.meta.totalEntries).toBe(2);
    });

    test('actions whose release status update fails are not added', async () => {
      const release = (await createRelease()).body.data;

      const failedRes = await withFailingStatusUpdate(() =>
        rq({
          method: 'POST',
          url: `/content-releases/${release.id}/actions/bulk`,
          body: [0, 1].map((index) => ({
            entryDocumentId: validEntries[index].data.documentId,
            contentType: productUID,
            type: 'publish',
          })),
        })
      );

      expect(failedRes.statusCode).toBe(500);
      expect(await getActionsByEntry(release.id)).toEqual({});
    });

    test('If entry is already in the release, it should not be added', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });
      expect(createActionRes.statusCode).toBe(201);

      const res = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/actions/bulk`,
        body: [
          {
            contentType: productUID,
            entryDocumentId: validEntries[0].data.documentId,
            type: 'publish',
          },
          {
            contentType: productUID,
            entryDocumentId: validEntries[1].data.documentId,
            type: 'publish',
          },
        ],
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.meta.entriesAlreadyInRelease).toBe(1);
      expect(res.body.meta.totalEntries).toBe(2);
    });

    test('An entry listed twice in the body is added once', async () => {
      const release = (await createRelease()).body.data;
      const documentId = validEntries[0].data.documentId;

      const res = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/actions/bulk`,
        body: [
          { contentType: productUID, entryDocumentId: documentId, type: 'publish' },
          { contentType: productUID, entryDocumentId: documentId, type: 'unpublish' },
        ],
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.meta.entriesAlreadyInRelease).toBe(1);
      expect(res.body.meta.totalEntries).toBe(2);
      expect(await getActionsByEntry(release.id)).toEqual({
        [documentId]: expect.objectContaining({ type: 'publish' }),
      });
      expect((await getRelease(release.id)).actions.meta.count).toBe(1);
    });
  });

  describe('Find Many Release Actions', () => {
    test('Find many release actions', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[1].data.documentId,
        type: 'publish',
      });

      const res = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}/actions`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.Product.length).toBe(2);
    });

    test('Group by action type', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[1].data.documentId,
        type: 'publish',
      });
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[2].data.documentId,
        type: 'unpublish',
      });

      const res = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}/actions?groupBy=action`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.publish.length).toBe(2);
      expect(res.body.data.unpublish.length).toBe(1);
    });

    describe('filtered', () => {
      const findFiltered = async (releaseId: number, filter: string) => {
        const res = await rq({
          method: 'GET',
          url: `/content-releases/${releaseId}/actions`,
          qs: { filter },
        });
        expect(res.statusCode).toBe(200);

        const actions = Object.values(res.body.data).flat() as { entryDocumentId: string }[];

        return {
          documentIds: actions.map((action) => action.entryDocumentId).sort(),
          total: res.body.meta.pagination.total,
        };
      };

      test('by readiness, on a planned release', async () => {
        const readyId = await createProduct({ valid: true });
        const notReadyId = await createProduct({ valid: false });
        // An unpublish needs no checks: it is always ready
        const unpublishId = await createProduct({ valid: false });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: readyId },
          { documentId: notReadyId },
          { documentId: unpublishId, type: 'unpublish' },
        ]);

        expect(await findFiltered(release.id, 'ready')).toEqual({
          documentIds: [readyId, unpublishId].sort(),
          total: 2,
        });
        expect(await findFiltered(release.id, 'notReady')).toEqual({
          documentIds: [notReadyId],
          total: 1,
        });
        // Nothing ran yet, so nothing was skipped
        expect(await findFiltered(release.id, 'skipped')).toEqual({ documentIds: [], total: 0 });
      });

      test('by what the run did, on a release that ran', async () => {
        const publishedId = await createProduct({ valid: true });
        const unpublishedId = await createProduct({ valid: true });
        await documents(ctx.server, productUID, 'publish', { documentId: unpublishedId });
        const skippedId = await createProduct({ valid: false });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: publishedId },
          { documentId: unpublishedId, type: 'unpublish' },
          { documentId: skippedId },
        ]);
        expect((await publishManually(release.id)).statusCode).toBe(200);

        expect(await findFiltered(release.id, 'released')).toEqual({
          documentIds: [publishedId, unpublishedId].sort(),
          total: 2,
        });
        expect(await findFiltered(release.id, 'skipped')).toEqual({
          documentIds: [skippedId],
          total: 1,
        });
      });

      test('by readiness, on a release that ran: what the run found', async () => {
        const heldId = await createProduct({ valid: true });
        const invalidId = await createProduct({ valid: false });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: heldId },
          { documentId: invalidId },
        ]);
        await expect(runScheduled(release.id)).rejects.toThrow(INVALID_PRODUCT_MESSAGE);

        // Held back by the invalid entry, the valid one is still ready
        expect(await findFiltered(release.id, 'ready')).toEqual({
          documentIds: [heldId],
          total: 1,
        });
        expect(await findFiltered(release.id, 'notReady')).toEqual({
          documentIds: [invalidId],
          total: 1,
        });
        expect(await findFiltered(release.id, 'skipped')).toEqual({
          documentIds: [heldId, invalidId].sort(),
          total: 2,
        });
      });

      test('a publish entry never validated is not ready, in the list and in the count', async () => {
        const validatedId = await createProduct({ valid: true });
        const neverValidatedId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: validatedId },
          { documentId: neverValidatedId },
        ]);
        // As an action stored before validation existed
        await queryDb(ctx.server, 'plugin::content-releases.release-action', 'update', {
          where: { release: release.id, entryDocumentId: neverValidatedId },
          data: { isEntryValid: null },
        });

        expect(await findFiltered(release.id, 'notReady')).toEqual({
          documentIds: [neverValidatedId],
          total: 1,
        });
        expect(await findFiltered(release.id, 'ready')).toEqual({
          documentIds: [validatedId],
          total: 1,
        });
        expect((await getRelease(release.id)).actions.meta.notReadyCount).toBe(1);
      });

      test('keeps the grouping of the entries it narrows', async () => {
        const readyId = await createProduct({ valid: true });
        const unpublishId = await createProduct({ valid: false });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: readyId },
          { documentId: await createProduct({ valid: false }) },
          { documentId: unpublishId, type: 'unpublish' },
        ]);

        const res = await rq({
          method: 'GET',
          url: `/content-releases/${release.id}/actions`,
          qs: { filter: 'ready', groupBy: 'action' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.meta.pagination.total).toBe(2);
        expect(
          Object.fromEntries(
            Object.entries(res.body.data).map(([type, actions]) => [
              type,
              (actions as { entryDocumentId: string }[]).map((action) => action.entryDocumentId),
            ])
          )
        ).toEqual({ publish: [readyId], unpublish: [unpublishId] });
      });

      test('a release that ran before outcomes existed lists every entry as released once migrated', async () => {
        const publishId = await createProduct({ valid: true });
        const unpublishId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: publishId },
          { documentId: unpublishId, type: 'unpublish' },
        ]);
        // As a release done before outcomes and totals existed
        await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
          where: { id: release.id },
          data: { releasedAt: new Date(), status: 'done' },
        });

        // Nothing recorded yet: no entry reads as skipped
        expect(await findFiltered(release.id, 'skipped')).toEqual({ documentIds: [], total: 0 });

        await run('runSyncMigrations');

        expect(await findFiltered(release.id, 'released')).toEqual({
          documentIds: [publishId, unpublishId].sort(),
          total: 2,
        });
        expect(await getRelease(release.id)).toMatchObject({
          status: 'done',
          totalPublishedEntries: 1,
          totalUnpublishedEntries: 1,
          totalSkippedEntries: 0,
        });
      });

      test('combines the outcome filter with a filter on the actions', async () => {
        const validId = await createProduct({ valid: true });
        const invalidId = await createProduct({ valid: false });
        const failingId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: validId },
          { documentId: invalidId },
          { documentId: failingId },
        ]);
        await failures.add('publish', failingId);
        try {
          expect((await publishManually(release.id)).statusCode).toBe(200);
        } finally {
          await failures.delete('publish', failingId);
        }

        const res = await rq({
          method: 'GET',
          url: `/content-releases/${release.id}/actions`,
          // Alone, `filter` matches the invalid and failing entries, `filters` the valid and invalid
          // ones: only the invalid entry matches both
          qs: { filter: 'skipped', filters: { entryDocumentId: { $in: [validId, invalidId] } } },
        });

        expect(res.statusCode).toBe(200);
        expect(
          (Object.values(res.body.data).flat() as { entryDocumentId: string }[]).map(
            (action) => action.entryDocumentId
          )
        ).toEqual([invalidId]);
      });

      test('narrows a run that released nothing to the entries that held it back', async () => {
        const heldId = await createProduct({ valid: true });
        const failingId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: heldId },
          { documentId: failingId },
        ]);
        await failures.add('publish', failingId);
        try {
          expect((await publishManually(release.id)).statusCode).toBe(400);
        } finally {
          await failures.delete('publish', failingId);
        }

        // Both were skipped, only the failing one for a reason of its own
        expect(await findFiltered(release.id, 'skipped')).toEqual({
          documentIds: [heldId, failingId].sort(),
          total: 2,
        });
        expect(await findFiltered(release.id, 'blocking')).toEqual({
          documentIds: [failingId],
          total: 1,
        });
      });

      test('rejects an unknown filter', async () => {
        const release = (await createRelease()).body.data;

        const res = await rq({
          method: 'GET',
          url: `/content-releases/${release.id}/actions`,
          qs: { filter: 'published' },
        });

        expect(res.statusCode).toBe(400);
      });
    });
  });

  describe('Edit Release Action', () => {
    test('Edit a release action', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      expect(createActionRes.statusCode).toBe(201);
      const releaseAction = createActionRes.body.data;

      const changeToUnpublishRes = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}/actions/${releaseAction.id}`,
        body: {
          type: 'unpublish',
        },
      });

      expect(changeToUnpublishRes.statusCode).toBe(200);
      expect(changeToUnpublishRes.body.data.type).toBe('unpublish');

      const changeToPublishRes = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}/actions/${releaseAction.id}`,
        body: {
          type: 'publish',
        },
      });

      expect(changeToPublishRes.statusCode).toBe(200);
      expect(changeToPublishRes.body.data.type).toBe('publish');
    });

    test('a type change whose release status update fails is not kept', async () => {
      const { release, documentId, releaseAction } = await createReleaseWithPublishAction();

      const failedRes = await withFailingStatusUpdate(() =>
        rq({
          method: 'PUT',
          url: `/content-releases/${release.id}/actions/${releaseAction.id}`,
          body: { type: 'unpublish' },
        })
      );

      expect(failedRes.statusCode).toBe(500);
      expect((await getActionsByEntry(release.id))[documentId].type).toBe('publish');
    });
  });

  describe('Delete a Release Action', () => {
    test('Delete a release action', async () => {
      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });
      const releaseAction = createActionRes.body.data;

      const res = await rq({
        method: 'DELETE',
        url: `/content-releases/${release.id}/actions/${releaseAction.id}`,
      });

      expect(res.statusCode).toBe(200);

      const findRes = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}/actions`,
      });

      expect(findRes.statusCode).toBe(200);
    });

    test('an action whose release status update fails on removal is kept', async () => {
      const { release, documentId, releaseAction } = await createReleaseWithPublishAction();

      const failedRes = await withFailingStatusUpdate(() =>
        rq({
          method: 'DELETE',
          url: `/content-releases/${release.id}/actions/${releaseAction.id}`,
        })
      );

      expect(failedRes.statusCode).toBe(500);
      expect((await getActionsByEntry(release.id))[documentId]).toMatchObject({
        id: releaseAction.id,
      });
    });

    test('cannot delete a release action that does not exist', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const res = await rq({
        method: 'DELETE',
        url: `/content-releases/${release.id}/actions/1`,
      });

      expect(res.statusCode).toBe(404);
      expect(res.body.error.message).toBe(
        `Action with id 1 not found in release with id ${release.id}`
      );
    });
  });

  describe('Find One Release', () => {
    test('Find a release', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      expect(createActionRes.statusCode).toBe(201);

      const res = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.name).toBe(release.name);
      expect(res.body.data.status).toBe('ready');
    });

    test('Release status is empty if doesnt have any actions', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const res = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.name).toBe(release.name);
      expect(res.body.data.status).toBe('empty');
    });

    test('Release status is blocked if at least one action is invalid and then change to ready if removed', async () => {
      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });
      const createActionRes = await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: invalidEntries[0].data.documentId,
        type: 'publish',
      });
      const releaseAction = createActionRes.body.data;

      const findBlockedRes = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}`,
      });

      expect(findBlockedRes.statusCode).toBe(200);
      expect(findBlockedRes.body.data.name).toBe(release.name);
      expect(findBlockedRes.body.data.status).toBe('blocked');

      const removeEntryRes = await rq({
        method: 'DELETE',
        url: `/content-releases/${release.id}/actions/${releaseAction.id}`,
      });

      expect(removeEntryRes.statusCode).toBe(200);

      const findReadyRes = await rq({
        method: 'GET',
        url: `/content-releases/${release.id}`,
      });

      expect(findReadyRes.statusCode).toBe(200);
      expect(findReadyRes.body.data.name).toBe(release.name);
      expect(findReadyRes.body.data.status).toBe('ready');
    });
  });

  describe('Edit Release', () => {
    test('Edit a release', async () => {
      const createReleaseRes = await createRelease();
      expect(createReleaseRes.statusCode).toBe(201);

      const release = createReleaseRes.body.data;

      const res = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}`,
        body: {
          name: 'Updated Release',
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.name).toBe('Updated Release');
    });

    test('cannot change to a name that already exists', async () => {
      const createFirstReleaseRes = await createRelease();
      const createSecondReleaseRes = await createRelease();

      const res = await rq({
        method: 'PUT',
        url: `/content-releases/${createFirstReleaseRes.body.data.id}`,
        body: {
          name: createSecondReleaseRes.body.data.name,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(
        `Release with name ${createSecondReleaseRes.body.data.name} already exists`
      );
    });

    test('an update without a schedule unschedules the release', async () => {
      const release = (
        await createRelease({
          scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          timezone: 'Europe/Paris',
        })
      ).body.data;

      expect((await run<string[]>('scheduledReleaseIds')).includes(String(release.id))).toBe(true);

      const res = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}`,
        body: { name: release.name },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ scheduledAt: null, timezone: null });
      expect((await run<string[]>('scheduledReleaseIds')).includes(String(release.id))).toBe(false);
    });

    test('changes the release condition and keeps it when omitted', async () => {
      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      const conditionRes = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}`,
        body: { name: release.name, releaseCondition: 'allow_partial' },
      });
      expect(conditionRes.statusCode).toBe(200);
      expect(conditionRes.body.data.releaseCondition).toBe('allow_partial');

      const renameRes = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}`,
        body: { name: 'Renamed Release' },
      });
      expect(renameRes.statusCode).toBe(200);
      expect(renameRes.body.data.releaseCondition).toBe('allow_partial');
    });

    test.each(['publish_everything', null])(
      'cannot change to release condition %p',
      async (releaseCondition) => {
        const createReleaseRes = await createRelease({ releaseCondition: 'allow_partial' });
        const release = createReleaseRes.body.data;

        const res = await rq({
          method: 'PUT',
          url: `/content-releases/${release.id}`,
          body: { name: release.name, releaseCondition },
        });
        expect(res.statusCode).toBe(400);

        const findRes = await rq({ method: 'GET', url: `/content-releases/${release.id}` });
        expect(findRes.body.data.releaseCondition).toBe('allow_partial');
      }
    );
  });

  describe('Legacy releases', () => {
    test('backfills a missing release condition to all_or_nothing and keeps explicit ones', async () => {
      const legacy = (await createRelease()).body.data;
      const allowPartial = (await createRelease({ releaseCondition: 'allow_partial' })).body.data;

      // Releases created before the field existed have no value in the column
      await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
        where: { id: legacy.id },
        data: { releaseCondition: null },
      });

      await run('runSyncMigrations');

      const legacyRes = await rq({ method: 'GET', url: `/content-releases/${legacy.id}` });
      const allowPartialRes = await rq({
        method: 'GET',
        url: `/content-releases/${allowPartial.id}`,
      });

      expect(legacyRes.body.data.releaseCondition).toBe('all_or_nothing');
      expect(allowPartialRes.body.data.releaseCondition).toBe('allow_partial');
    });
  });

  describe('Publish Release', () => {
    test('Publish a release', async () => {
      const createFirstReleaseRes = await createRelease();
      const release = createFirstReleaseRes.body.data;
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      const res = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('done');
    });

    test('cannot publish a release that is already published', async () => {
      const createFirstReleaseRes = await createRelease();
      const release = createFirstReleaseRes.body.data;
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[0].data.documentId,
        type: 'publish',
      });

      const firstPublishRes = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });

      expect(firstPublishRes.statusCode).toBe(200);
      expect(firstPublishRes.body.data.status).toBe('done');

      const secondPublishRes = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });

      expect(secondPublishRes.statusCode).toBe(400);
      expect(secondPublishRes.body.error.message).toBe('Release already published');
    });

    test('cannot publish a release if at least one action is invalid', async () => {
      const createFirstReleaseRes = await createRelease();
      const release = createFirstReleaseRes.body.data;
      // Created before the invalid action, so it comes first in the run
      const validDocumentId = await createProduct({ valid: true });
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validDocumentId,
        type: 'publish',
      });
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: invalidEntries[0].data.documentId,
        type: 'publish',
      });

      const res = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(
        'description must be a `string` type, but the final value was: `null`.'
      );

      // Rejected before any write: the release stays planned
      const found = await getRelease(release.id);
      expect(found.status).toBe('blocked');
      expect(found.releasedAt).toBeNull();
      expect(await hasPublishedVersion(productUID, validDocumentId)).toBe(false);
    });

    test('retrieves relations correctly in content API after publishing release', async () => {
      const categoryEntry = await createEntry(categoryUID, { name: 'Tech' });
      const articleEntry = await createEntry(articleUID, {
        title: 'My Article',
        categories: [{ documentId: categoryEntry.data.documentId }],
      });

      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      await createReleaseAction(release.id, {
        contentType: categoryUID,
        entryDocumentId: categoryEntry.data.documentId,
        type: 'publish',
      });
      await createReleaseAction(release.id, {
        contentType: articleUID,
        entryDocumentId: articleEntry.data.documentId,
        type: 'publish',
      });

      const publishRes = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });
      expect(publishRes.statusCode).toBe(200);
      expect(publishRes.body.data.status).toBe('done');

      const apiRes = await rqContent({
        method: 'GET',
        url: `/articles`,
        qs: { populate: 'categories' },
      });

      expect(apiRes.statusCode).toBe(200);
      expect(apiRes.body.data).toHaveLength(1);

      const article = apiRes.body.data[0];
      expect(article.attributes?.title ?? article.title).toBe('My Article');

      const categories =
        article.attributes?.categories?.data ??
        article.attributes?.categories ??
        article.categories;
      expect(categories).toBeDefined();
      const categoryList = Array.isArray(categories) ? categories : [categories];
      expect(categoryList).toHaveLength(1);
      const categoryData = categoryList[0];
      const categoryName = categoryData.attributes?.name ?? categoryData.name;
      expect(categoryName).toBe('Tech');
    });

    test('publishes a release when a self-relation target was modified between related sources', async () => {
      const parentPage = await createEntry(pageUID, { title: 'Initial Parent Page' });
      await documents(ctx.server, pageUID, 'publish', { documentId: parentPage.data.documentId });
      const firstChildPage = await createEntry(pageUID, {
        title: 'First child with modified relation target',
        parent: { documentId: parentPage.data.documentId, locale: null },
      });
      const secondChildPage = await createEntry(pageUID, {
        title: 'Second child with modified relation target',
        parent: { documentId: parentPage.data.documentId, locale: null },
      });

      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      await createReleaseAction(release.id, {
        contentType: pageUID,
        entryDocumentId: firstChildPage.data.documentId,
        type: 'publish',
      });

      await documents(ctx.server, pageUID, 'update', {
        documentId: parentPage.data.documentId,
        data: { title: 'Updated Parent Page' },
      });

      await createReleaseAction(release.id, {
        contentType: pageUID,
        entryDocumentId: parentPage.data.documentId,
        type: 'publish',
      });

      await createReleaseAction(release.id, {
        contentType: pageUID,
        entryDocumentId: secondChildPage.data.documentId,
        type: 'publish',
      });

      const publishRes = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });

      expect(publishRes.statusCode).toBe(200);
      expect(publishRes.body.data.status).toBe('done');

      const firstPublishedChildRes = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${pageUID}/${firstChildPage.data.documentId}`,
        qs: { status: 'published' },
      });
      const secondPublishedChildRes = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${pageUID}/${secondChildPage.data.documentId}`,
        qs: { status: 'published' },
      });

      expect(firstPublishedChildRes.statusCode).toBe(200);
      expect(firstPublishedChildRes.body.data.parent).toMatchObject({ count: 1 });
      expect(secondPublishedChildRes.statusCode).toBe(200);
      expect(secondPublishedChildRes.body.data.parent).toMatchObject({ count: 1 });
    });

    test('publishes self-related parent and child in one release and preserves relation', async () => {
      const parentPage = await createEntry(pageUID, { title: 'Parent Page' });
      const childPage = await createEntry(pageUID, {
        title: 'Child Page',
        parent: { documentId: parentPage.data.documentId, locale: null },
      });

      const createReleaseRes = await createRelease();
      const release = createReleaseRes.body.data;

      await createReleaseAction(release.id, {
        contentType: pageUID,
        entryDocumentId: parentPage.data.documentId,
        type: 'publish',
      });
      await createReleaseAction(release.id, {
        contentType: pageUID,
        entryDocumentId: childPage.data.documentId,
        type: 'publish',
      });

      const publishRes = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/publish`,
      });

      expect(publishRes.statusCode).toBe(200);
      expect(publishRes.body.data.status).toBe('done');

      const publishedChildRes = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${pageUID}/${childPage.data.documentId}`,
        qs: { status: 'published' },
      });

      expect(publishedChildRes.statusCode).toBe(200);
      expect(publishedChildRes.body.data.parent).toMatchObject({ count: 1 });
    });
  });

  describe('Release status with a release condition', () => {
    const switchCondition = (
      release: { id: number; name: string },
      releaseCondition: ReleaseCondition
    ) => {
      return rq({
        method: 'PUT',
        url: `/content-releases/${release.id}`,
        body: { name: release.name, releaseCondition },
      });
    };

    test('an allow_partial release with an invalid entry among valid ones is ready, and switching the condition recalculates it', async () => {
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: true }) },
        { documentId: await createProduct({ valid: false }) },
      ]);

      expect((await getRelease(release.id)).status).toBe('ready');

      expect((await switchCondition(release, 'all_or_nothing')).statusCode).toBe(200);
      expect((await getRelease(release.id)).status).toBe('blocked');

      expect((await switchCondition(release, 'allow_partial')).statusCode).toBe(200);
      expect((await getRelease(release.id)).status).toBe('ready');
    });

    test('an allow_partial release with no publishable entry is blocked', async () => {
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: false }) },
        { documentId: await createProduct({ valid: false }) },
      ]);

      expect((await getRelease(release.id)).status).toBe('blocked');
    });

    test('an allow_partial release with only unpublish entries is ready', async () => {
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: false }), type: 'unpublish' },
      ]);

      expect((await getRelease(release.id)).status).toBe('ready');
    });

    test('an unpublish entry whose draft became invalid does not block the release', async () => {
      const toUnpublishId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId: toUnpublishId });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: true }) },
        { documentId: toUnpublishId, type: 'unpublish' },
      ]);

      await documents(ctx.server, productUID, 'update', {
        documentId: toUnpublishId,
        data: { description: null },
      });
      // Edits no longer mark unpublish actions invalid; earlier versions did, so such rows exist
      await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
        where: { release: { id: release.id }, entryDocumentId: toUnpublishId },
        data: { isEntryValid: false },
      });
      await run('updateReleaseStatus', { releaseId: release.id });

      expect((await getRelease(release.id)).status).toBe('ready');

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('done');
      expect(await hasPublishedVersion(productUID, toUnpublishId)).toBe(false);
    });
  });

  describe('Publish Release with a release condition', () => {
    test('allow_partial publishes the publishable entries, skips the others and ends partial', async () => {
      const validIds: string[] = [];
      for (let i = 0; i < 7; i += 1) {
        validIds.push(await createProduct({ valid: true }));
      }
      const invalidIds = [
        await createProduct({ valid: false }),
        await createProduct({ valid: false }),
      ];
      const failingId = await createProduct({ valid: true });
      await failures.add('publish', failingId);

      try {
        // The failing entry sits in the middle of the run, with valid entries on both sides
        const release = await createReleaseWithActions(
          'allow_partial',
          [
            validIds[0],
            invalidIds[0],
            validIds[1],
            validIds[2],
            failingId,
            validIds[3],
            invalidIds[1],
            validIds[4],
            validIds[5],
            validIds[6],
          ].map((documentId) => ({ documentId }))
        );

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('partial');
        expect(res.body.meta).toEqual({
          totalEntries: 10,
          totalPublishedEntries: 7,
          totalUnpublishedEntries: 0,
          totalSkippedEntries: 3,
        });

        const found = await getRelease(release.id);
        expect(found.status).toBe('partial');
        expect(found.releasedAt).not.toBeNull();
        expect(found).toMatchObject({
          totalPublishedEntries: 7,
          totalUnpublishedEntries: 0,
          totalSkippedEntries: 3,
        });

        for (const documentId of validIds) {
          expect(await hasPublishedVersion(productUID, documentId)).toBe(true);
        }
        for (const documentId of [...invalidIds, failingId]) {
          expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
        }
      } finally {
        await failures.delete('publish', failingId);
      }
    });

    test('allow_partial keeps the published version of an entry whose draft became invalid', async () => {
      const documentId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId });
      await documents(ctx.server, productUID, 'update', {
        documentId,
        data: { description: null },
      });

      const release = await createReleaseWithActions('allow_partial', [
        { documentId },
        { documentId: await createProduct({ valid: true }) },
      ]);

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('partial');

      const published = await documents<{ description: string } | null>(
        ctx.server,
        productUID,
        'findOne',
        {
          documentId,
          status: 'published',
        }
      );
      expect(published?.description).toBe('Description');
    });

    test('allow_partial with only an unpublish entry released ends partial', async () => {
      const publishedId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId: publishedId });

      const release = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: false }) },
        { documentId: await createProduct({ valid: false }) },
        { documentId: publishedId, type: 'unpublish' },
      ]);

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('partial');
      expect(res.body.meta).toEqual({
        totalEntries: 3,
        totalPublishedEntries: 0,
        totalUnpublishedEntries: 1,
        totalSkippedEntries: 2,
      });
      expect(await hasPublishedVersion(productUID, publishedId)).toBe(false);
    });

    test('allow_partial where every entry is released ends done', async () => {
      const toPublishId = await createProduct({ valid: true });
      const toUnpublishId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId: toUnpublishId });

      const release = await createReleaseWithActions('allow_partial', [
        { documentId: toPublishId },
        { documentId: toUnpublishId, type: 'unpublish' },
      ]);

      const onPublishEvent = await watchEvents('releases.publish');
      const stopListening = onPublishEvent.stop;
      let res;
      try {
        res = await publishManually(release.id);
      } finally {
        await stopListening();
      }

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('done');
      expect(res.body.meta).toEqual({
        totalEntries: 2,
        totalPublishedEntries: 1,
        totalUnpublishedEntries: 1,
        totalSkippedEntries: 0,
      });
      expect(
        (await onPublishEvent.calls()).filter(([payload]) => payload.release?.id === release.id)
      ).toEqual([
        [
          expect.objectContaining({
            isPublished: true,
            release: expect.objectContaining({ status: 'done', totalSkippedEntries: 0 }),
          }),
        ],
      ]);

      const found = await getRelease(release.id);
      expect(found.status).toBe('done');
      expect(found.releasedAt).not.toBeNull();
      expect(await hasPublishedVersion(productUID, toPublishId)).toBe(true);
      expect(await hasPublishedVersion(productUID, toUnpublishId)).toBe(false);
    });

    const createProductWithTakenSku = async (): Promise<string> => {
      // Per test: a published value stays taken for the tests after it
      const sku = `sku-${Math.random().toString(36).slice(2)}`;
      const { data: holder } = await createEntry(productUID, {
        name: 'Holds the sku',
        description: 'Description',
        sku,
      });
      await documents(ctx.server, productUID, 'publish', { documentId: holder.documentId });
      const { data } = await createEntry(productUID, {
        name: 'Same sku',
        description: 'Description',
        sku,
      });

      return data.documentId;
    };

    const createProductWithShortCode = async (): Promise<string> => {
      const { data } = await createEntry(productUID, {
        name: 'Short code',
        description: 'Description',
        code: 'ab',
      });

      return data.documentId;
    };

    test.each([
      ['a unique value another published entry holds', createProductWithTakenSku],
      ['a value shorter than its minimum length', createProductWithShortCode],
    ])(
      'allow_partial skips an entry with %s and publishes the others',
      async (_, createSkipped) => {
        const validId = await createProduct({ valid: true });
        const skippedId = await createSkipped();
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: skippedId },
          { documentId: validId },
        ]);

        expect((await getRelease(release.id)).status).toBe('ready');

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('partial');
        expect(await hasPublishedVersion(productUID, validId)).toBe(true);
        expect(await hasPublishedVersion(productUID, skippedId)).toBe(false);
      }
    );

    test('allow_partial skips an entry that no longer exists', async () => {
      const validId = await createProduct({ valid: true });
      const vanishedId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: vanishedId },
        { documentId: validId },
      ]);

      // Removed without the hooks that take a deleted entry out of its releases, so its action
      // stays and points at nothing
      await queryDb(ctx.server, productUID, 'delete', { where: { documentId: vanishedId } });

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('partial');
      expect(await hasPublishedVersion(productUID, validId)).toBe(true);
    });

    test('allow_partial with no publishable entry: a manual publish is rejected and the release stays blocked', async () => {
      const invalidIds = [
        await createProduct({ valid: false }),
        await createProduct({ valid: false }),
      ];
      const release = await createReleaseWithActions(
        'allow_partial',
        invalidIds.map((documentId) => ({ documentId }))
      );

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(INVALID_PRODUCT_MESSAGE);
      // Refused, not run: no frozen release comes with the error
      expect(res.body.error.details?.release).toBeUndefined();

      const found = await getRelease(release.id);
      expect(found.status).toBe('blocked');
      expect(found.releasedAt).toBeNull();
      expect(found).toMatchObject({
        totalPublishedEntries: null,
        totalUnpublishedEntries: null,
        totalSkippedEntries: null,
      });
      for (const documentId of invalidIds) {
        expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
      }
    });

    test('allow_partial with no publishable entry: a scheduled run fails', async () => {
      const invalidIds = [
        await createProduct({ valid: false }),
        await createProduct({ valid: false }),
      ];
      const release = await createReleaseWithActions(
        'allow_partial',
        invalidIds.map((documentId) => ({ documentId }))
      );

      await expect(runScheduled(release.id)).rejects.toThrow('No entries were published');

      const found = await getRelease(release.id);
      expect(found.status).toBe('failed');
      expect(found.releasedAt).not.toBeNull();
      expect(found).toMatchObject({
        totalPublishedEntries: 0,
        totalUnpublishedEntries: 0,
        totalSkippedEntries: 2,
      });
      for (const documentId of invalidIds) {
        expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
      }
    });

    test('allow_partial where every entry fails at publish ends failed, with every entry skipped', async () => {
      const failingIds = [
        await createProduct({ valid: true }),
        await createProduct({ valid: true }),
      ];
      for (const documentId of failingIds) {
        await failures.add('publish', documentId);
      }

      try {
        const release = await createReleaseWithActions(
          'allow_partial',
          failingIds.map((documentId) => ({ documentId }))
        );

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe('No entries were published');
        // The run happened: the release it froze comes with the error
        expect(res.body.error.details.release).toMatchObject({
          id: release.id,
          status: 'failed',
          totalSkippedEntries: 2,
        });

        const found = await getRelease(release.id);
        expect(found.status).toBe('failed');
        expect(found.releasedAt).not.toBeNull();
        expect(found).toMatchObject({
          totalPublishedEntries: 0,
          totalUnpublishedEntries: 0,
          totalSkippedEntries: 2,
        });
      } finally {
        for (const documentId of failingIds) {
          await failures.delete('publish', documentId);
        }
      }
    });

    test('scheduled all_or_nothing run with an invalid entry publishes nothing and ends failed', async () => {
      // Ordered before the invalid entry: a run that wrote as it went would commit it
      const validId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: validId },
        { documentId: await createProduct({ valid: false }) },
      ]);

      await expect(runScheduled(release.id)).rejects.toThrow(INVALID_PRODUCT_MESSAGE);

      const found = await getRelease(release.id);
      expect(found.status).toBe('failed');
      expect(found.releasedAt).not.toBeNull();
      expect(found).toMatchObject({
        totalPublishedEntries: 0,
        totalUnpublishedEntries: 0,
        totalSkippedEntries: 2,
      });
      expect(await hasPublishedVersion(productUID, validId)).toBe(false);
    });

    test('all_or_nothing manual publish stores the validity it found, so out-of-date state reads blocked', async () => {
      const validId = await createProduct({ valid: true });
      const invalidId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: validId },
        { documentId: invalidId },
      ]);

      // The stored validity no longer matches the entry, as when the entry changes through a
      // path that doesn't revalidate its release actions
      await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
        where: { release: { id: release.id } },
        data: { isEntryValid: true },
      });
      await run('updateReleaseStatus', { releaseId: release.id });
      expect((await getRelease(release.id)).status).toBe('ready');

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(INVALID_PRODUCT_MESSAGE);

      const invalidAction = await queryDb<{ isEntryValid: boolean }>(
        ctx.server,
        'plugin::content-releases.release-action',
        'findOne',
        { where: { release: { id: release.id }, entryDocumentId: invalidId } }
      );
      expect(invalidAction.isEntryValid).toBe(false);

      const found = await getRelease(release.id);
      expect(found.status).toBe('blocked');
      expect(found.releasedAt).toBeNull();
      expect(await hasPublishedVersion(productUID, validId)).toBe(false);
    });

    test('all_or_nothing run stopped by an error rolls back what went out and ends failed', async () => {
      const documentIds: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        documentIds.push(await createProduct({ valid: true }));
      }
      await failures.add('publish', documentIds[2]);

      try {
        const release = await createReleaseWithActions(
          'all_or_nothing',
          documentIds.map((documentId) => ({ documentId }))
        );

        const res = await publishManually(release.id);

        // Names what stopped the run, with the release it froze
        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe("An entry couldn't be released (Error)");
        expect(res.body.error.details.release).toMatchObject({ status: 'failed' });

        const found = await getRelease(release.id);
        expect(found.status).toBe('failed');
        expect(found.releasedAt).not.toBeNull();
        expect(found).toMatchObject({
          totalPublishedEntries: 0,
          totalUnpublishedEntries: 0,
          totalSkippedEntries: 5,
        });

        // The two entries published before the error are rolled back with the run
        for (const documentId of documentIds) {
          expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
        }
      } finally {
        await failures.delete('publish', documentIds[2]);
      }
    });

    test('all_or_nothing run stopped by an error on its first entry ends failed', async () => {
      const documentIds = [
        await createProduct({ valid: true }),
        await createProduct({ valid: true }),
      ];
      await failures.add('publish', documentIds[0]);

      try {
        const release = await createReleaseWithActions(
          'all_or_nothing',
          documentIds.map((documentId) => ({ documentId }))
        );

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(400);

        const found = await getRelease(release.id);
        expect(found.status).toBe('failed');
        expect(found.releasedAt).not.toBeNull();
        for (const documentId of documentIds) {
          expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
        }
      } finally {
        await failures.delete('publish', documentIds[0]);
      }
    });

    // A database error is rolled back with its savepoint, so the outcome is the same on every
    // database: on Postgres, it would otherwise abort the whole transaction
    test('allow_partial run with a database error skips the entry and keeps the others', async () => {
      const publishedId = await createProduct({ valid: true });
      const failingId = await createProduct({ valid: true });
      await failures.add('database', failingId);
      const onPublishEvent = await watchEvents('releases.publish');
      const stopListening = onPublishEvent.stop;

      try {
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: publishedId },
          { documentId: failingId },
        ]);

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('partial');
        expect(await hasPublishedVersion(productUID, publishedId)).toBe(true);
        expect(await hasPublishedVersion(productUID, failingId)).toBe(false);
        expect(await onPublishEvent.calls()).toHaveLength(1);
        expect((await onPublishEvent.calls())[0][0]).toMatchObject({
          isPublished: true,
          release: {
            id: release.id,
            status: 'partial',
            totalPublishedEntries: 1,
            totalUnpublishedEntries: 0,
            totalSkippedEntries: 1,
          },
        });
      } finally {
        await stopListening();
        await failures.delete('database', failingId);
      }
    });

    test('all_or_nothing run with a database error publishes nothing and ends failed', async () => {
      const publishedFirstId = await createProduct({ valid: true });
      const failingId = await createProduct({ valid: true });
      await failures.add('database', failingId);
      const onPublishEvent = await watchEvents('releases.publish');
      const stopListening = onPublishEvent.stop;

      try {
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: publishedFirstId },
          { documentId: failingId },
        ]);

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(400);
        const found = await getRelease(release.id);
        expect(found.status).toBe('failed');
        expect(found.releasedAt).not.toBeNull();
        expect(await hasPublishedVersion(productUID, publishedFirstId)).toBe(false);
        expect(await onPublishEvent.calls()).toHaveLength(1);
        expect((await onPublishEvent.calls())[0][0]).toMatchObject({
          isPublished: false,
          release: {
            id: release.id,
            status: 'failed',
            totalPublishedEntries: 0,
            totalUnpublishedEntries: 0,
            totalSkippedEntries: 2,
          },
        });
      } finally {
        await stopListening();
        await failures.delete('database', failingId);
      }
    });

    describe('a database error outside the entries rolls the whole run back', () => {
      const publishWithFailure = async (
        releaseId: number,
        kind: 'findMany' | 'updateMany'
      ): Promise<{ statusCode: number; publishEvents: unknown[] }> => {
        const onPublishEvent = await watchEvents('releases.publish');
        const stopListening = onPublishEvent.stop;
        await run('failNextActionQuery', { kind });

        try {
          const res = await publishManually(releaseId);

          return { statusCode: res.statusCode, publishEvents: await onPublishEvent.calls() };
        } finally {
          await run('failNextActionQuery', { kind: null });
          await stopListening();
        }
      };

      test('reading the entries fails: the release stays planned', async () => {
        const ids = [await createProduct({ valid: true }), await createProduct({ valid: true })];
        const release = await createReleaseWithActions(
          'all_or_nothing',
          ids.map((documentId) => ({ documentId }))
        );

        const { statusCode, publishEvents } = await publishWithFailure(release.id, 'findMany');

        expect(statusCode).toBe(500);
        expect(await getRelease(release.id)).toMatchObject({ status: 'ready', releasedAt: null });
        for (const documentId of ids) {
          expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
        }
        expect(publishEvents).toHaveLength(0);
      });

      test.each(['all_or_nothing', 'allow_partial'] as const)(
        '%s: writing the result fails after every entry went out: all of them are rolled back',
        async (releaseCondition) => {
          const ids = [await createProduct({ valid: true }), await createProduct({ valid: true })];
          const release = await createReleaseWithActions(
            releaseCondition,
            ids.map((documentId) => ({ documentId }))
          );

          const { statusCode, publishEvents } = await publishWithFailure(release.id, 'updateMany');

          expect(statusCode).toBe(500);
          expect(await getRelease(release.id)).toMatchObject({
            status: 'ready',
            releasedAt: null,
          });
          for (const documentId of ids) {
            expect(await hasPublishedVersion(productUID, documentId)).toBe(false);
          }
          expect((await getActionsByEntry(release.id))[ids[0]].outcome).toBeNull();
          expect(publishEvents).toHaveLength(0);
        }
      );

      test('a scheduled run stopped by the check whose Failed write fails rolls back too', async () => {
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: await createProduct({ valid: true }) },
          { documentId: await createProduct({ valid: false }) },
        ]);
        const onPublishEvent = await watchEvents('releases.publish');
        const stopListening = onPublishEvent.stop;

        await run('failNextActionQuery', { kind: 'updateMany' });

        try {
          await expect(runScheduled(release.id)).rejects.toThrow();
        } finally {
          await run('failNextActionQuery', { kind: null });
          await stopListening();
        }

        expect(await getRelease(release.id)).toMatchObject({
          status: 'blocked',
          releasedAt: null,
        });
        expect(await onPublishEvent.calls()).toEqual([]);

        // Left planned, the release is frozen by the overdue sweep once its date has passed
        await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
          where: { id: release.id },
          data: { scheduledAt: new Date(Date.now() - 10 * 60 * 1000) },
        });
        await run('freezeOverdueReleases');

        expect(await getRelease(release.id)).toMatchObject({
          status: 'failed',
          failureReason: 'missed_schedule',
          releasedAt: expect.any(String),
        });
      });

      test('a manual publish rejected by the check whose write fails stays blocked', async () => {
        const validId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: validId },
          { documentId: await createProduct({ valid: false }) },
        ]);
        expect((await getRelease(release.id)).status).toBe('blocked');

        const { statusCode, publishEvents } = await publishWithFailure(release.id, 'updateMany');

        expect(statusCode).toBe(500);
        expect(await getRelease(release.id)).toMatchObject({
          status: 'blocked',
          releasedAt: null,
        });
        expect(await hasPublishedVersion(productUID, validId)).toBe(false);
        expect(publishEvents).toHaveLength(0);
      });
    });

    describe('a release frozen as failed', () => {
      const createFailedRelease = async () => {
        const invalidId = await createProduct({ valid: false });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: await createProduct({ valid: true }) },
          { documentId: invalidId },
        ]);
        await expect(runScheduled(release.id)).rejects.toThrow(INVALID_PRODUCT_MESSAGE);

        return { release, invalidId };
      };

      test('leaves Pending', async () => {
        const { release } = await createFailedRelease();

        const res = await rq({
          method: 'GET',
          url: '/content-releases?filters[releasedAt][$notNull]=false',
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data.map(({ id }: { id: number }) => id)).not.toContain(release.id);
        expect(res.body.meta.pendingReleasesCount).toBe(0);
      });

      test('is left out of the entry pickers and the homepage widget', async () => {
        const { release, invalidId } = await createFailedRelease();
        const unattachedId = await createProduct({ valid: true });

        const [attached, notAttached, mapped, upcoming] = await Promise.all([
          rq({
            method: 'GET',
            url: '/content-releases/getByDocumentAttached',
            qs: { contentType: productUID, entryDocumentId: invalidId, hasEntryAttached: true },
          }),
          rq({
            method: 'GET',
            url: '/content-releases/getByDocumentAttached',
            qs: {
              contentType: productUID,
              entryDocumentId: unattachedId,
              hasEntryAttached: false,
            },
          }),
          rq({
            method: 'GET',
            url: '/content-releases/mapEntriesToReleases',
            qs: { contentTypeUid: productUID, documentIds: [invalidId] },
          }),
          rq({ method: 'GET', url: '/content-releases/homepage/upcoming-releases' }),
        ]);

        for (const res of [attached, notAttached, upcoming]) {
          expect(res.statusCode).toBe(200);
          expect(res.body.data.map(({ id }: { id: number }) => id)).not.toContain(release.id);
        }
        expect(mapped.statusCode).toBe(200);
        expect(mapped.body.data[invalidId]).toBeUndefined();
      });

      test('keeps its status when an entry gets fixed, and cannot be published again', async () => {
        const { release, invalidId } = await createFailedRelease();
        const plannedRelease = await createReleaseWithActions('all_or_nothing', [
          { documentId: invalidId },
        ]);

        const fixRes = await rq({
          method: 'PUT',
          url: `/content-manager/collection-types/${productUID}/${invalidId}`,
          body: { name: 'Fixed product', description: 'Description' },
        });
        expect(fixRes.statusCode).toBe(200);

        expect(
          await waitFor(
            async () => (await getActionsByEntry(plannedRelease.id))[invalidId].isEntryValid
          )
        ).toBe(true);

        await run('updateReleaseStatus', { releaseId: release.id });

        expect((await getRelease(release.id)).status).toBe('failed');
        expect((await getActionsByEntry(release.id))[invalidId]).toMatchObject({
          outcome: 'skipped_invalid',
          isEntryValid: false,
        });

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe('Release already published');
      });

      test('cannot be edited or deleted', async () => {
        const { release } = await createFailedRelease();

        const updateRes = await rq({
          method: 'PUT',
          url: `/content-releases/${release.id}`,
          body: { name: 'Renamed' },
        });
        expect(updateRes.statusCode).toBe(400);
        expect(updateRes.body.error.message).toBe('Release already published');

        const deleteRes = await rq({ method: 'DELETE', url: `/content-releases/${release.id}` });
        expect(deleteRes.statusCode).toBe(400);
        expect(deleteRes.body.error.message).toBe('Release already published');
      });

      test('cannot gain, lose or change entries', async () => {
        const { release, invalidId } = await createFailedRelease();
        const { id: actionId } = (await getActionsByEntry(release.id))[invalidId];
        const newEntry = {
          contentType: productUID,
          entryDocumentId: await createProduct({ valid: true }),
          type: 'publish',
        };

        const responses = [
          await createReleaseAction(release.id, newEntry),
          await rq({
            method: 'POST',
            url: `/content-releases/${release.id}/actions/bulk`,
            body: [newEntry],
          }),
          await rq({
            method: 'PUT',
            url: `/content-releases/${release.id}/actions/${actionId}`,
            body: { type: 'unpublish' },
          }),
          await rq({
            method: 'DELETE',
            url: `/content-releases/${release.id}/actions/${actionId}`,
          }),
        ];

        for (const res of responses) {
          expect(res.statusCode).toBe(400);
          expect(res.body.error.message).toBe('Release already published');
        }
        expect(Object.keys(await getActionsByEntry(release.id))).toHaveLength(2);
        expect((await getActionsByEntry(release.id))[invalidId]).toMatchObject({
          type: 'publish',
          outcome: 'skipped_invalid',
        });
      });
    });

    test('deleting an entry of a done release leaves it done, with its totals', async () => {
      const documentIds = [
        await createProduct({ valid: true }),
        await createProduct({ valid: true }),
      ];
      const release = await createReleaseWithActions(
        'all_or_nothing',
        documentIds.map((documentId) => ({ documentId }))
      );
      expect((await publishManually(release.id)).statusCode).toBe(200);

      const res = await rq({
        method: 'DELETE',
        url: `/content-manager/collection-types/${productUID}/${documentIds[0]}`,
      });
      expect(res.statusCode).toBe(200);

      await run('updateReleaseStatus', { releaseId: release.id });

      expect(await getRelease(release.id)).toMatchObject({
        status: 'done',
        totalPublishedEntries: 2,
        totalUnpublishedEntries: 0,
        totalSkippedEntries: 0,
      });
    });

    test('a scheduled run of a release with no entries ends done', async () => {
      const release = (await createRelease()).body.data;

      await runScheduled(release.id);

      const found = await getRelease(release.id);
      expect(found.status).toBe('done');
      expect(found.releasedAt).not.toBeNull();
    });

    test('a manual publish of an allow_partial release with no entries ends done', async () => {
      const release = (await createRelease({ releaseCondition: 'allow_partial' })).body.data;
      expect((await getRelease(release.id)).status).toBe('empty');

      const res = await publishManually(release.id);

      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('done');
      expect(res.body.meta).toEqual({
        totalEntries: 0,
        totalPublishedEntries: 0,
        totalUnpublishedEntries: 0,
        totalSkippedEntries: 0,
      });
    });

    describe('with a required review stage', () => {
      let workflow: Response['body'];

      const createReviewItem = async ({
        approved,
        code,
      }: {
        approved: boolean;
        code?: string;
      }): Promise<string> => {
        const { data } = await createEntry(reviewItemUID, { name: 'Review item', code });

        if (approved) {
          const res = await rq({
            method: 'PUT',
            url: `/review-workflows/content-manager/collection-types/${reviewItemUID}/${data.documentId}/stage`,
            body: { data: { id: workflow.stages[1].id } },
          });
          expect(res.statusCode).toBe(200);
        }

        return data.documentId;
      };

      beforeAll(async () => {
        const res = await rq({
          method: 'POST',
          url: '/review-workflows/workflows?populate=*',
          body: {
            data: {
              name: `release-stage-${Math.random().toString(36)}`,
              contentTypes: [reviewItemUID],
              stages: [{ name: 'Review' }, { name: 'Done' }],
              stageRequiredToPublishName: 'Done',
            },
          },
        });
        expect(res.statusCode).toBe(201);
        workflow = res.body.data;
      });

      afterAll(async () => {
        // Otherwise the workflow deletion revalidates the last test's release in the background
        await deleteAllReleases();
        await rq({ method: 'DELETE', url: `/review-workflows/workflows/${workflow.id}` });
      });

      test('allow_partial publishes the entry at the required stage and skips the other', async () => {
        const approvedId = await createReviewItem({ approved: true });
        const notApprovedId = await createReviewItem({ approved: false });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: notApprovedId, contentType: reviewItemUID },
          { documentId: approvedId, contentType: reviewItemUID },
        ]);

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('partial');
        expect(await hasPublishedVersion(reviewItemUID, approvedId)).toBe(true);
        expect(await hasPublishedVersion(reviewItemUID, notApprovedId)).toBe(false);
      });

      test('all_or_nothing manual publish is rejected with the stage error and stays blocked', async () => {
        const approvedId = await createReviewItem({ approved: true });
        const notApprovedId = await createReviewItem({ approved: false });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: approvedId, contentType: reviewItemUID },
          { documentId: notApprovedId, contentType: reviewItemUID },
        ]);

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe('Entry is not at the required stage to publish');

        const found = await getRelease(release.id);
        expect(found.status).toBe('blocked');
        expect(await hasPublishedVersion(reviewItemUID, approvedId)).toBe(false);
        expect(await hasPublishedVersion(reviewItemUID, notApprovedId)).toBe(false);
      });

      test('an entry not at the required stage is recorded as skipped_not_approved with its stage and the required one', async () => {
        const notApprovedId = await createReviewItem({ approved: false });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: notApprovedId, contentType: reviewItemUID },
          { documentId: await createReviewItem({ approved: true }), contentType: reviewItemUID },
        ]);

        expect((await publishManually(release.id)).statusCode).toBe(200);

        const actions = await getActionsByEntry(release.id);
        expect(actions[notApprovedId]).toMatchObject({
          outcome: 'skipped_not_approved',
          isEntryValid: false,
        });
        expect(actions[notApprovedId].reason).toEqual({
          stage: {
            entryStage: { id: workflow.stages[0].id, name: 'Review' },
            requiredStage: { id: workflow.stages[1].id, name: 'Done' },
          },
        });
      });

      test('an entry that is both invalid and not at the required stage is recorded as skipped_invalid, with both reasons', async () => {
        const failsBothId = await createReviewItem({ approved: false, code: 'ab' });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: failsBothId, contentType: reviewItemUID },
          { documentId: await createReviewItem({ approved: true }), contentType: reviewItemUID },
        ]);

        expect((await publishManually(release.id)).statusCode).toBe(200);

        const actions = await getActionsByEntry(release.id);
        expect(actions[failsBothId].outcome).toBe('skipped_invalid');
        expect(actions[failsBothId].reason).toEqual({
          validation: { errors: [{ path: ['code'], message: expect.any(String) }] },
          stage: {
            entryStage: { id: workflow.stages[0].id, name: 'Review' },
            requiredStage: { id: workflow.stages[1].id, name: 'Done' },
          },
        });
      });

      test('a release from skipped entries checks the stage of each entry as it is now', async () => {
        const approvedSinceId = await createReviewItem({ approved: false });
        const notApprovedId = await createReviewItem({ approved: false });
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: approvedSinceId, contentType: reviewItemUID },
          { documentId: notApprovedId, contentType: reviewItemUID },
        ]);
        await expect(runScheduled(release.id)).rejects.toThrow('No entries were published');
        const approveRes = await rq({
          method: 'PUT',
          url: `/review-workflows/content-manager/collection-types/${reviewItemUID}/${approvedSinceId}/stage`,
          body: { data: { id: workflow.stages[1].id } },
        });
        expect(approveRes.statusCode).toBe(200);

        const res = await rq({
          method: 'POST',
          url: `/content-releases/${release.id}/create-from-skipped-entries`,
          body: { name: 'Approved since', scheduledAt: null, releaseCondition: 'allow_partial' },
        });

        expect(res.statusCode).toBe(201);
        const actions = await getActionsByEntry(res.body.data.id);
        expect(actions[approvedSinceId]).toMatchObject({ isEntryValid: true, reason: null });
        expect(actions[notApprovedId]).toMatchObject({
          isEntryValid: false,
          reason: {
            stage: {
              entryStage: { id: workflow.stages[0].id, name: 'Review' },
              requiredStage: { id: workflow.stages[1].id, name: 'Done' },
            },
          },
        });
        expect(res.body.data.status).toBe('ready');
      });
    });

    describe('with a unique field', () => {
      // Published with this slug, then its draft edited: both versions hold the slug
      const createPublishedSlugItemWithEditedDraft = async (slug: string): Promise<string> => {
        const { data } = await createEntry(slugItemUID, { title: 'Published', slug });
        await documents(ctx.server, slugItemUID, 'publish', { documentId: data.documentId });
        await documents(ctx.server, slugItemUID, 'update', {
          documentId: data.documentId,
          data: { title: 'Edited' },
        });

        return data.documentId;
      };

      test('an entry whose published version holds its slug is publishable', async () => {
        const documentId = await createPublishedSlugItemWithEditedDraft('published-and-edited');
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId, contentType: slugItemUID },
        ]);

        expect((await getRelease(release.id)).status).toBe('ready');

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('done');
        const published = await documents<{ title: string; slug: string } | null>(
          ctx.server,
          slugItemUID,
          'findOne',
          {
            documentId,
            status: 'published',
          }
        );
        expect(published?.title).toBe('Edited');
      });

      test('an entry whose slug another published entry holds is not publishable', async () => {
        await createPublishedSlugItemWithEditedDraft('taken');
        const { data } = await createEntry(slugItemUID, { title: 'Draft', slug: 'taken' });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: data.documentId, contentType: slugItemUID },
        ]);

        expect((await getRelease(release.id)).status).toBe('blocked');

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe('This attribute must be unique');
        expect(await hasPublishedVersion(slugItemUID, data.documentId)).toBe(false);
      });

      // Both entries pass the check before the run: nothing published holds the contested slug
      // yet. The first one then publishes it, so the second one's publish, which removes its
      // published version before it validates the new one, fails the unique check.
      // Prefixed per test: a published slug stays taken for the tests after it.
      const createContestedSlugItems = async (prefix: string) => {
        const { data: first } = await createEntry(slugItemUID, {
          title: 'Never published',
          slug: `${prefix}-contested`,
        });
        const { data: second } = await createEntry(slugItemUID, {
          title: 'Published',
          slug: `${prefix}-original`,
        });
        await documents(ctx.server, slugItemUID, 'publish', { documentId: second.documentId });
        await documents(ctx.server, slugItemUID, 'update', {
          documentId: second.documentId,
          data: { slug: `${prefix}-contested` },
        });

        return { firstId: first.documentId, secondId: second.documentId };
      };

      const getPublishedSlug = async (documentId: string) => {
        const published = await documents<{ title: string; slug: string } | null>(
          ctx.server,
          slugItemUID,
          'findOne',
          {
            documentId,
            status: 'published',
          }
        );

        return published?.slug ?? null;
      };

      test('allow_partial: an entry that fails the unique check at publish keeps its published version', async () => {
        const { firstId, secondId } = await createContestedSlugItems('partial');
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: firstId, contentType: slugItemUID },
          { documentId: secondId, contentType: slugItemUID },
        ]);

        expect((await getRelease(release.id)).status).toBe('ready');

        const res = await publishManually(release.id);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.status).toBe('partial');
        expect(await getPublishedSlug(firstId)).toBe('partial-contested');
        // Still online, as it was before the run
        expect(await getPublishedSlug(secondId)).toBe('partial-original');
        expect((await getActionsByEntry(release.id))[secondId]).toMatchObject({
          outcome: 'skipped_invalid',
          reason: {
            validation: {
              errors: [{ path: ['slug'], message: 'This attribute must be unique' }],
            },
          },
        });
      });

      test('all_or_nothing: an entry that fails the unique check at publish rolls the whole run back', async () => {
        const { firstId, secondId } = await createContestedSlugItems('all-or-nothing');
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: firstId, contentType: slugItemUID },
          { documentId: secondId, contentType: slugItemUID },
        ]);
        const onEntryPublish = await watchEvents('entry.publish');
        const stopListening = onEntryPublish.stop;

        try {
          const res = await publishManually(release.id);

          expect(res.statusCode).toBe(400);
          expect(res.body.error.message).toBe('This attribute must be unique');
          expect((await getRelease(release.id)).status).toBe('failed');
          expect(await getPublishedSlug(firstId)).toBeNull();
          expect(await getPublishedSlug(secondId)).toBe('all-or-nothing-original');
          // The rolled-back publish of the first entry announces nothing
          expect(await onEntryPublish.calls()).toEqual([]);
          const actions = await getActionsByEntry(release.id);
          expect(actions[secondId]).toMatchObject({
            outcome: 'skipped_invalid',
            reason: {
              validation: {
                errors: [{ path: ['slug'], message: 'This attribute must be unique' }],
              },
            },
          });
          expect(actions[firstId]).toMatchObject({ outcome: 'skipped_held', reason: null });
        } finally {
          await stopListening();
        }
      });
    });
  });

  describe('Entry outcomes', () => {
    test('an entry the run publishes is recorded as published', async () => {
      const documentId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId }]);

      expect((await publishManually(release.id)).statusCode).toBe(200);

      const actions = await getActionsByEntry(release.id);
      expect(actions[documentId]).toMatchObject({ outcome: 'published', reason: null });
    });

    test('an unpublish entry is recorded as unpublished, even when it was not published', async () => {
      const publishedId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId: publishedId });
      const neverPublishedId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: publishedId, type: 'unpublish' },
        { documentId: neverPublishedId, type: 'unpublish' },
      ]);

      expect((await publishManually(release.id)).statusCode).toBe(200);

      const actions = await getActionsByEntry(release.id);
      expect(actions[publishedId]).toMatchObject({ outcome: 'unpublished', reason: null });
      expect(actions[neverPublishedId]).toMatchObject({ outcome: 'unpublished', reason: null });
    });

    test('a run stores the validity it found, replacing one that had gone out of date', async () => {
      const fixedId = await createProduct({ valid: true });
      const brokenId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: fixedId },
        { documentId: brokenId },
      ]);

      // Changed through paths that don't revalidate the release actions
      await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
        where: { release: { id: release.id }, entryDocumentId: fixedId },
        data: { isEntryValid: false },
      });
      await queryDb(ctx.server, productUID, 'updateMany', {
        where: { documentId: brokenId },
        data: { description: null },
      });

      expect((await publishManually(release.id)).statusCode).toBe(200);

      const actions = await getActionsByEntry(release.id);
      expect(actions[fixedId]).toMatchObject({ outcome: 'published', isEntryValid: true });
      expect(actions[brokenId]).toMatchObject({
        outcome: 'skipped_invalid',
        isEntryValid: false,
      });
    });

    test('an invalid entry is recorded as skipped_invalid with its field errors, without the submitted values', async () => {
      const invalidId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: invalidId },
        { documentId: await createProduct({ valid: true }) },
      ]);

      expect((await publishManually(release.id)).statusCode).toBe(200);

      const actions = await getActionsByEntry(release.id);
      expect(actions[invalidId].outcome).toBe('skipped_invalid');
      expect(actions[invalidId].reason).toEqual({
        validation: {
          errors: [{ path: ['description'], message: INVALID_PRODUCT_RECORDED_MESSAGE }],
        },
      });
    });

    test('an allow_partial entry that errors at publish is recorded as skipped_error with only the error name', async () => {
      const failingId = await createProduct({ valid: true });
      await failures.add('publish', failingId);

      try {
        const release = await createReleaseWithActions('allow_partial', [
          { documentId: failingId },
          { documentId: await createProduct({ valid: true }) },
        ]);

        expect((await publishManually(release.id)).statusCode).toBe(200);

        const actions = await getActionsByEntry(release.id);
        // It had passed the check: only releasing it threw
        expect(actions[failingId]).toMatchObject({
          outcome: 'skipped_error',
          isEntryValid: true,
        });
        // The test middleware throws a plain Error; its message must not be kept
        expect(actions[failingId].reason).toEqual({ error: { name: 'Error' } });
      } finally {
        await failures.delete('publish', failingId);
      }
    });

    test('a scheduled all_or_nothing run held back by an invalid entry records it as skipped_invalid and the others as skipped_held', async () => {
      const validId = await createProduct({ valid: true });
      const invalidId = await createProduct({ valid: false });
      const toUnpublishId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId: toUnpublishId });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: validId },
        { documentId: invalidId },
        { documentId: toUnpublishId, type: 'unpublish' },
      ]);

      await expect(runScheduled(release.id)).rejects.toThrow(INVALID_PRODUCT_MESSAGE);

      const actions = await getActionsByEntry(release.id);
      expect(actions[invalidId].outcome).toBe('skipped_invalid');
      expect(actions[validId]).toMatchObject({
        outcome: 'skipped_held',
        isEntryValid: true,
        reason: null,
      });
      expect(actions[toUnpublishId]).toMatchObject({
        outcome: 'skipped_held',
        isEntryValid: true,
        reason: null,
      });
    });

    test('an all_or_nothing run stopped by an error records the failing entry as skipped_error and the others as skipped_held', async () => {
      const documentIds = [
        await createProduct({ valid: true }),
        await createProduct({ valid: true }),
        await createProduct({ valid: true }),
      ];
      const [releasedBeforeId, failingId, notReachedId] = documentIds;
      await failures.add('publish', failingId);

      try {
        const release = await createReleaseWithActions(
          'all_or_nothing',
          documentIds.map((documentId) => ({ documentId }))
        );

        expect((await publishManually(release.id)).statusCode).toBe(400);

        const actions = await getActionsByEntry(release.id);
        expect(actions[failingId]).toMatchObject({
          outcome: 'skipped_error',
          reason: { error: { name: 'Error' } },
        });
        // Rolled back with the run, so held back like the entry the run never reached
        expect(actions[releasedBeforeId]).toMatchObject({
          outcome: 'skipped_held',
          reason: null,
        });
        expect(actions[notReachedId]).toMatchObject({ outcome: 'skipped_held', reason: null });
      } finally {
        await failures.delete('publish', failingId);
      }
    });

    test('an allow_partial entry whose check throws is recorded as skipped_error and the others are published', async () => {
      const uncheckableId = await createProduct({ valid: true });
      const validId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: uncheckableId },
        { documentId: validId },
      ]);

      await failures.add('read', uncheckableId);
      try {
        expect((await publishManually(release.id)).statusCode).toBe(200);
      } finally {
        await failures.delete('read', uncheckableId);
      }

      const actions = await getActionsByEntry(release.id);
      expect(actions[uncheckableId]).toMatchObject({
        outcome: 'skipped_error',
        isEntryValid: false,
        reason: { error: { name: 'Error' } },
      });
      expect(actions[validId].outcome).toBe('published');
    });

    test('an all_or_nothing release with an entry whose check throws refuses a manual publish', async () => {
      const uncheckableId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: uncheckableId },
        { documentId: await createProduct({ valid: true }) },
      ]);

      await failures.add('read', uncheckableId);
      let res;
      try {
        res = await publishManually(release.id);
      } finally {
        await failures.delete('read', uncheckableId);
      }

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe("An entry couldn't be checked (Error)");
      // A check that threw found nothing about its entry: the validity stored before stays
      expect(await getRelease(release.id)).toMatchObject({ releasedAt: null, status: 'ready' });
      expect((await getActionsByEntry(release.id))[uncheckableId]).toMatchObject({
        isEntryValid: true,
        reason: null,
        outcome: null,
      });
    });

    test('a scheduled allow_partial run with no publishable entry records each entry with its own skip reason', async () => {
      const invalidIds = [
        await createProduct({ valid: false }),
        await createProduct({ valid: false }),
      ];
      const release = await createReleaseWithActions(
        'allow_partial',
        invalidIds.map((documentId) => ({ documentId }))
      );

      await expect(runScheduled(release.id)).rejects.toThrow('No entries were published');

      const actions = await getActionsByEntry(release.id);
      for (const documentId of invalidIds) {
        expect(actions[documentId]).toMatchObject({
          outcome: 'skipped_invalid',
          reason: {
            validation: {
              errors: [{ path: ['description'], message: INVALID_PRODUCT_RECORDED_MESSAGE }],
            },
          },
        });
      }
    });

    test('a rejected manual publish records no outcome: the release did not run', async () => {
      const validId = await createProduct({ valid: true });
      const invalidId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: validId },
        { documentId: invalidId },
      ]);

      expect((await publishManually(release.id)).statusCode).toBe(400);

      const actions = await getActionsByEntry(release.id);
      expect(actions[validId]).toMatchObject({ outcome: null, reason: null });
      expect(actions[invalidId]).toMatchObject({
        outcome: null,
        isEntryValid: false,
        reason: { validation: expect.any(Object) },
      });
    });

    test('fixing a skipped entry after the run leaves what the run recorded unchanged', async () => {
      const skippedId = await createProduct({ valid: false });
      const ranRelease = await createReleaseWithActions('allow_partial', [
        { documentId: skippedId },
        { documentId: await createProduct({ valid: true }) },
      ]);
      expect((await publishManually(ranRelease.id)).statusCode).toBe(200);
      // A planned release with the same entry shows when the fix has been taken into account
      const plannedRelease = await createReleaseWithActions('allow_partial', [
        { documentId: skippedId },
      ]);
      const recorded = (await getActionsByEntry(ranRelease.id))[skippedId];

      const fixRes = await rq({
        method: 'PUT',
        url: `/content-manager/collection-types/${productUID}/${skippedId}`,
        body: { description: 'Fixed' },
      });
      expect(fixRes.statusCode).toBe(200);

      // The update revalidates release actions without awaiting it
      expect(
        await waitFor(
          async () => (await getActionsByEntry(plannedRelease.id))[skippedId].isEntryValid
        )
      ).toBe(true);

      const after = (await getActionsByEntry(ranRelease.id))[skippedId];
      expect({
        isEntryValid: after.isEntryValid,
        outcome: after.outcome,
        reason: after.reason,
      }).toEqual({
        isEntryValid: false,
        outcome: 'skipped_invalid',
        reason: recorded.reason,
      });
    });

    test('deleting an entry keeps its action in a release that ran, with what the run recorded', async () => {
      const deletedId = await createProduct({ valid: false });
      const ranRelease = await createReleaseWithActions('allow_partial', [
        { documentId: deletedId },
        { documentId: await createProduct({ valid: true }) },
      ]);
      expect((await publishManually(ranRelease.id)).statusCode).toBe(200);
      // A planned release with the same entry shows when the deletion has been taken into account
      const plannedRelease = await createReleaseWithActions('allow_partial', [
        { documentId: deletedId },
      ]);
      const recorded = (await getActionsByEntry(ranRelease.id))[deletedId];

      // All locales: deleting a single locale of a non-localized entry keeps its actions (EE-254)
      await documents(ctx.server, productUID, 'delete', { documentId: deletedId, locale: '*' });

      // The deletion removes release actions without awaiting it
      expect(
        await waitFor(
          async () => (await getActionsByEntry(plannedRelease.id))[deletedId] === undefined
        )
      ).toBe(true);

      const kept = (await getActionsByEntry(ranRelease.id))[deletedId];
      expect(kept).toMatchObject({
        outcome: 'skipped_invalid',
        reason: recorded.reason,
        entry: null,
        status: null,
      });
      expect((await getRelease(ranRelease.id)).status).toBe('partial');
    });
  });

  describe('Create a release from skipped entries', () => {
    const createFromSkippedEntries = (
      releaseId: number,
      body: Record<string, unknown> = {},
      request: typeof rq = rq
    ) =>
      request({
        method: 'POST',
        url: `/content-releases/${releaseId}/create-from-skipped-entries`,
        body: { name: `From skipped ${Math.random().toString(36)}`, scheduledAt: null, ...body },
      });

    // An allow_partial release that ran: one entry published, two skipped
    const createPartialRelease = async () => {
      const publishedId = await createProduct({ valid: true });
      const invalidId = await createProduct({ valid: false });
      const failingId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: publishedId },
        { documentId: invalidId },
        { documentId: failingId },
      ]);

      await failures.add('publish', failingId);
      try {
        expect((await publishManually(release.id)).statusCode).toBe(200);
      } finally {
        await failures.delete('publish', failingId);
      }
      expect((await getRelease(release.id)).status).toBe('partial');

      return { release, publishedId, invalidId, failingId };
    };

    test('carries over every skipped entry, in order, in a new planned release', async () => {
      const { release, invalidId, failingId } = await createPartialRelease();

      const res = await createFromSkippedEntries(release.id);

      expect(res.statusCode).toBe(201);
      const newRelease = res.body.data;
      expect(newRelease).toMatchObject({
        releasedAt: null,
        status: 'blocked',
        actions: { meta: { count: 2 } },
      });
      const actions = await queryDb<Array<Record<string, unknown> & { entryDocumentId: string }>>(
        ctx.server,
        'plugin::content-releases.release-action',
        'findMany',
        {
          where: { release: { id: newRelease.id } },
          orderBy: { id: 'asc' },
        }
      );
      expect(actions.map((action) => action.entryDocumentId)).toEqual([invalidId, failingId]);
      for (const action of actions) {
        expect(action).toMatchObject({ type: 'publish', outcome: null });
      }
    });

    test('carries over only the entries asked for', async () => {
      const { release, failingId } = await createPartialRelease();
      const sourceActions = await getActionsByEntry(release.id);

      const res = await createFromSkippedEntries(release.id, {
        actionIds: [sourceActions[failingId].id],
      });

      expect(res.statusCode).toBe(201);
      const actions = await getActionsByEntry(res.body.data.id);
      expect(Object.keys(actions)).toEqual([failingId]);
      expect(res.body.data.status).toBe('ready');
    });

    test('rejects an entry the run released, or an entry of another release', async () => {
      const { release, publishedId, failingId } = await createPartialRelease();
      const sourceActions = await getActionsByEntry(release.id);
      const publishedActionId = sourceActions[publishedId].id;
      const other = await createPartialRelease();
      const otherActionId = (await getActionsByEntry(other.release.id))[other.failingId].id;

      for (const actionId of [publishedActionId, otherActionId]) {
        const res = await createFromSkippedEntries(release.id, {
          actionIds: [sourceActions[failingId].id, actionId],
        });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe(
          `Actions with ids ${actionId} are not skipped entries of release ${release.id}`
        );
      }
    });

    test('the new release gets the name, schedule, timezone and release condition sent', async () => {
      const { release } = await createPartialRelease();

      const res = await createFromSkippedEntries(release.id, {
        name: 'Second try',
        scheduledAt: new Date('2024-10-10T00:00:00.000Z'),
        timezone: 'Europe/Madrid',
        releaseCondition: 'all_or_nothing',
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        name: 'Second try',
        scheduledAt: '2024-10-10T00:00:00.000Z',
        timezone: 'Europe/Madrid',
        releaseCondition: 'all_or_nothing',
      });
    });

    test('validates the new release like any new release', async () => {
      const { release } = await createPartialRelease();
      const { name } = (await createRelease()).body.data;

      const res = await createFromSkippedEntries(release.id, { name });
      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(`Release with name ${name} already exists`);

      const pastRes = await createFromSkippedEntries(release.id, {
        scheduledAt: new Date('2022-10-10T00:00:00.000Z'),
        timezone: 'Europe/Madrid',
      });
      expect(pastRes.statusCode).toBe(400);
      expect(pastRes.body.error.message).toBe('Scheduled at must be later than now');

      // Body validation errors
      for (const [body, path] of [
        [{ releaseCondition: 'publish_everything' }, ['releaseCondition']],
        [{ actionIds: [] }, ['actionIds']],
        [{ actionIds: ['abc'] }, ['actionIds', '0']],
        [{ actionIds: [1.5] }, ['actionIds', '0']],
        [{ actionIds: [2 ** 31] }, ['actionIds', '0']],
        [{ actionIds: null }, ['actionIds']],
        [{ unknownField: true }, []],
      ] as const) {
        const bodyRes = await createFromSkippedEntries(release.id, body);
        expect(bodyRes.statusCode).toBe(400);
        expect(
          bodyRes.body.error.details.errors.map((error: { path: string[] }) => error.path)
        ).toEqual([path]);
      }
    });

    test('carries over every entry of a failed release, with its type', async () => {
      const validId = await createProduct({ valid: true });
      const invalidId = await createProduct({ valid: false });
      const toUnpublishId = await createProduct({ valid: true });
      await documents(ctx.server, productUID, 'publish', { documentId: toUnpublishId });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: validId },
        { documentId: invalidId },
        { documentId: toUnpublishId, type: 'unpublish' },
      ]);
      await expect(runScheduled(release.id)).rejects.toThrow(INVALID_PRODUCT_MESSAGE);

      const res = await createFromSkippedEntries(release.id);

      expect(res.statusCode).toBe(201);
      const actions = await getActionsByEntry(res.body.data.id);
      expect(Object.keys(actions).sort()).toEqual([validId, invalidId, toUnpublishId].sort());
      expect(actions[validId]).toMatchObject({ type: 'publish', isEntryValid: true });
      expect(actions[invalidId]).toMatchObject({ type: 'publish', isEntryValid: false });
      expect(actions[toUnpublishId]).toMatchObject({ type: 'unpublish', isEntryValid: true });
      expect(res.body.data.status).toBe('blocked');
    });

    test('rejects a release that failed before the upgrade, whose skipped entries are unknown', async () => {
      const ids = [await createProduct({ valid: true }), await createProduct({ valid: false })];
      const release = await createReleaseWithActions(
        'all_or_nothing',
        ids.map((documentId) => ({ documentId }))
      );
      // As a failed run left it before failed runs were frozen
      await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
        where: { id: release.id },
        data: { status: 'failed' },
      });
      await run('freezeOverdueReleases');

      const res = await createFromSkippedEntries(release.id);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe(
        'Release failed before the upgrade, so its skipped entries are unknown'
      );
    });

    test('each entry starts from its current state, not from what the run recorded', async () => {
      const fixedId = await createProduct({ valid: false });
      const stillBrokenId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: fixedId },
        { documentId: stillBrokenId },
      ]);
      await expect(runScheduled(release.id)).rejects.toThrow('No entries were published');

      for (const [documentId, data] of [
        [fixedId, { description: 'Fixed' }],
        // Description fixed, but the code is too short to publish
        [stillBrokenId, { description: 'Fixed', code: 'ab' }],
      ] as const) {
        const updateRes = await rq({
          method: 'PUT',
          url: `/content-manager/collection-types/${productUID}/${documentId}`,
          body: data,
        });
        expect(updateRes.statusCode).toBe(200);
      }

      const res = await createFromSkippedEntries(release.id, {
        releaseCondition: 'allow_partial',
      });

      expect(res.statusCode).toBe(201);
      const actions = await getActionsByEntry(res.body.data.id);
      expect(actions[fixedId]).toMatchObject({ isEntryValid: true, reason: null, outcome: null });
      expect(actions[stillBrokenId]).toMatchObject({ isEntryValid: false, outcome: null });
      expect(actions[stillBrokenId].reason.validation.errors).toEqual([
        { path: ['code'], message: expect.any(String) },
      ]);
      expect(await getRelease(res.body.data.id)).toMatchObject({
        status: 'ready',
        actions: { meta: { count: 2, notReadyCount: 1 } },
      });
    });

    test('leaves out an entry deleted since the run', async () => {
      const { release, invalidId, failingId } = await createPartialRelease();
      const { id: invalidActionId } = (await getActionsByEntry(release.id))[invalidId];
      await documents(ctx.server, productUID, 'delete', { documentId: invalidId, locale: '*' });

      const res = await createFromSkippedEntries(release.id);

      expect(res.statusCode).toBe(201);
      expect(Object.keys(await getActionsByEntry(res.body.data.id))).toEqual([failingId]);

      const requestedRes = await createFromSkippedEntries(release.id, {
        actionIds: [invalidActionId],
      });
      expect(requestedRes.statusCode).toBe(400);
      expect(requestedRes.body.error.message).toBe(
        'The requested entries can no longer be released'
      );
    });

    test('each entry keeps its locale, and a locale deleted since the run is left out', async () => {
      // No description: neither locale can be published
      const bothLocales = await documents<{ documentId: string }>(
        ctx.server,
        localizedItemUID,
        'create',
        {
          data: { name: 'Both locales' },
          locale: 'en',
        }
      );
      await documents(ctx.server, localizedItemUID, 'update', {
        documentId: bothLocales.documentId,
        locale: 'fr',
        data: { name: 'Les deux' },
      });
      const frenchOnly = await documents<{ documentId: string }>(
        ctx.server,
        localizedItemUID,
        'create',
        {
          data: { name: 'Français' },
          locale: 'fr',
        }
      );

      const release = (await createRelease({ releaseCondition: 'allow_partial' })).body.data;
      for (const [documentId, locale] of [
        [bothLocales.documentId, 'en'],
        [bothLocales.documentId, 'fr'],
        [frenchOnly.documentId, 'fr'],
      ]) {
        const addRes = await rq({
          method: 'POST',
          url: `/content-releases/${release.id}/actions`,
          body: {
            contentType: localizedItemUID,
            entryDocumentId: documentId,
            locale,
            type: 'publish',
          },
        });
        expect(addRes.statusCode).toBe(201);
      }
      await expect(runScheduled(release.id)).rejects.toThrow('No entries were published');

      await documents(ctx.server, localizedItemUID, 'delete', {
        documentId: bothLocales.documentId,
        locale: 'fr',
      });

      const res = await createFromSkippedEntries(release.id);

      expect(res.statusCode).toBe(201);
      const actionsRes = await rq({
        method: 'GET',
        url: `/content-releases/${res.body.data.id}/actions`,
        qs: { pageSize: 100 },
      });
      const carried = (
        Object.values(actionsRes.body.data).flat() as Array<{
          entryDocumentId: string;
          locale: { code: string } | null;
        }>
      ).map(
        (action: { entryDocumentId: string; locale: { code: string } | null }) =>
          `${action.entryDocumentId}:${action.locale?.code}`
      );
      expect(carried.sort()).toEqual(
        [`${bothLocales.documentId}:en`, `${frenchOnly.documentId}:fr`].sort()
      );
    });

    test('the new release is separate: changing or deleting it leaves the original as it ran', async () => {
      const { release, invalidId, failingId } = await createPartialRelease();
      const sourceActions = await getActionsByEntry(release.id);
      const newRelease = (await createFromSkippedEntries(release.id)).body.data;
      const newActions = await getActionsByEntry(newRelease.id);

      const changes = [
        await rq({
          method: 'PUT',
          url: `/content-releases/${newRelease.id}/actions/${newActions[failingId].id}`,
          body: { type: 'unpublish' },
        }),
        await rq({
          method: 'DELETE',
          url: `/content-releases/${newRelease.id}/actions/${newActions[invalidId].id}`,
        }),
        await rq({ method: 'DELETE', url: `/content-releases/${newRelease.id}` }),
      ];
      for (const changeRes of changes) {
        expect(changeRes.statusCode).toBe(200);
      }

      expect(await getActionsByEntry(release.id)).toEqual(sourceActions);
      expect((await getRelease(release.id)).status).toBe('partial');
    });

    test('creates nothing when the new release status cannot be written', async () => {
      const { release } = await createPartialRelease();

      const res = await withFailingStatusUpdate(() =>
        createFromSkippedEntries(release.id, { name: 'Rolled back' })
      );

      expect(res.statusCode).toBe(500);
      const pending = await rq({ method: 'GET', url: '/content-releases' });
      expect(pending.body.meta.pendingReleasesCount).toBe(0);
    });

    test('rejects a planned or done release, and a release that does not exist', async () => {
      const planned = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: false }) },
      ]);
      const done = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: true }) },
      ]);
      expect((await publishManually(done.id)).statusCode).toBe(200);
      expect((await getRelease(done.id)).status).toBe('done');

      const plannedRes = await createFromSkippedEntries(planned.id);
      expect(plannedRes.statusCode).toBe(400);
      expect(plannedRes.body.error.message).toBe('Release not published yet');

      const doneRes = await createFromSkippedEntries(done.id);
      expect(doneRes.statusCode).toBe(400);
      expect(doneRes.body.error.message).toBe('Release has no skipped entries');

      expect((await createFromSkippedEntries(999999)).statusCode).toBe(404);
    });

    describe('permissions', () => {
      // The role of each user holds only these actions (PERMISSION_USERS, in the seed plan)
      const createRequestWith = async (name: keyof typeof PERMISSION_USERS, actions: string[]) => {
        expect(PERMISSION_USERS[name]).toEqual(actions);

        return asRq(await createAdminClient(ctx.server, permissionUser(name)));
      };

      test('needs the permissions to create a release and add its entries', async () => {
        const { release } = await createPartialRelease();
        const rqCreateOnly = await createRequestWith('create-only', [
          'plugin::content-releases.create',
        ]);
        const rqAddOnly = await createRequestWith('add-only', [
          'plugin::content-releases.create-action',
        ]);
        const rqCreateAndAdd = await createRequestWith('create-and-add', [
          'plugin::content-releases.create',
          'plugin::content-releases.create-action',
        ]);

        expect((await createFromSkippedEntries(release.id, {}, rqCreateOnly)).statusCode).toBe(403);
        expect((await createFromSkippedEntries(release.id, {}, rqAddOnly)).statusCode).toBe(403);
        expect((await createFromSkippedEntries(release.id, {}, rqCreateAndAdd)).statusCode).toBe(
          201
        );
      });
    });
  });

  describe('Find Many Releases', () => {
    test('Find many not published releases', async () => {
      await createRelease();
      await createRelease();

      const res = await rq({
        method: 'GET',
        url: '/content-releases?filters[releasedAt][$notNull]=false',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.length).toBe(2);
      expect(res.body.meta.pendingReleasesCount).toBe(2);
    });

    test('lists each release with what its run did, and empty totals for a planned one', async () => {
      const ranRelease = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: true }) },
        { documentId: await createProduct({ valid: false }) },
      ]);
      expect((await publishManually(ranRelease.id)).statusCode).toBe(200);
      const plannedRelease = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: true }) },
      ]);

      // Released releases from earlier tests stay listed: only read this one from the done tab
      const [doneRes, pendingRes] = await Promise.all([
        rq({
          method: 'GET',
          url: '/content-releases',
          qs: { filters: { id: ranRelease.id, releasedAt: { $notNull: true } } },
        }),
        rq({ method: 'GET', url: '/content-releases?filters[releasedAt][$notNull]=false' }),
      ]);

      expect(doneRes.statusCode).toBe(200);
      expect(doneRes.body.data).toEqual([
        expect.objectContaining({
          id: ranRelease.id,
          totalPublishedEntries: 1,
          totalUnpublishedEntries: 0,
          totalSkippedEntries: 1,
        }),
      ]);
      expect(pendingRes.statusCode).toBe(200);
      expect(pendingRes.body.data).toEqual([
        expect.objectContaining({
          id: plannedRelease.id,
          totalPublishedEntries: null,
          totalUnpublishedEntries: null,
          totalSkippedEntries: null,
        }),
      ]);
    });

    test('counts the releases of each status, whatever the filters', async () => {
      const findStatusCounts = async (filters: Record<string, unknown>) => {
        const res = await rq({ method: 'GET', url: '/content-releases', qs: { filters } });
        expect(res.statusCode).toBe(200);

        return res.body.meta.statusCounts;
      };
      const before = await findStatusCounts({});
      await createRelease();
      await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: false }) },
      ]);

      const after = await findStatusCounts({ status: 'done' });

      expect(after).toEqual({
        ...before,
        empty: before.empty + 1,
        blocked: before.blocked + 1,
      });
      expect(Object.keys(after).sort()).toEqual(
        ['blocked', 'done', 'empty', 'failed', 'partial', 'ready'].sort()
      );
    });

    test('filters by status, release condition and schedule', async () => {
      const DAY = 24 * 60 * 60 * 1000;
      // Three pending releases at most: the default license caps them there
      const blocked = await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: false }) },
      ]);
      const scheduledRes = await createRelease({
        releaseCondition: 'allow_partial',
        scheduledAt: new Date(Date.now() + DAY),
        timezone: 'Europe/Paris',
      });
      const laterRes = await createRelease({
        releaseCondition: 'all_or_nothing',
        scheduledAt: new Date(Date.now() + 3 * DAY),
        timezone: 'Europe/Paris',
      });
      expect(scheduledRes.statusCode).toBe(201);
      expect(laterRes.statusCode).toBe(201);
      const scheduled = scheduledRes.body.data;
      const later = laterRes.body.data;
      // Only read these three releases
      const ids = [blocked.id, scheduled.id, later.id];
      const findIds = async (filters: Record<string, unknown>) => {
        const res = await rq({
          method: 'GET',
          url: '/content-releases',
          qs: { filters: { id: { $in: ids }, ...filters } },
        });
        expect(res.statusCode).toBe(200);

        return res.body.data.map((release: { id: number }) => release.id).sort();
      };

      expect(await findIds({ status: { $in: ['blocked'] } })).toEqual([blocked.id]);
      expect(await findIds({ releaseCondition: 'allow_partial' })).toEqual([scheduled.id]);
      expect(await findIds({ scheduledAt: { $null: true } })).toEqual([blocked.id]);

      // As the releases page sends them: combined, with "is not" and a date range
      expect(await findIds({ $and: [{ status: { $ne: 'empty' } }] })).toEqual([blocked.id]);
      expect(
        await findIds({
          $and: [{ status: { $ne: 'blocked' } }, { releaseCondition: { $eq: 'all_or_nothing' } }],
        })
      ).toEqual([later.id]);
      const now = Date.now();
      const start = new Date(now).toISOString();
      const end = new Date(now + 2 * DAY).toISOString();
      expect(await findIds({ $and: [{ scheduledAt: { $gte: start, $lt: end } }] })).toEqual([
        scheduled.id,
      ]);
      // "is not" on a date: outside its bounds. Releases without a date don't match, as with $ne
      expect(
        await findIds({
          $and: [{ $or: [{ scheduledAt: { $lt: start } }, { scheduledAt: { $gte: end } }] }],
        })
      ).toEqual([later.id]);
    });

    test('sorts by schedule with the unscheduled releases first, most recently updated first', async () => {
      // Straight to the database: the default license caps pending releases at three
      const insert = async (name: string, scheduledAt: string | null, updatedAt: string) => {
        const release = await queryDb<{ id: number }>(
          ctx.server,
          'plugin::content-releases.release',
          'create',
          {
            data: {
              name,
              scheduledAt,
              updatedAt,
              status: 'empty',
              releaseCondition: 'all_or_nothing',
            },
          }
        );

        return release.id;
      };
      // Only read these releases: released ones from earlier tests can't be deleted
      const ids = [
        await insert('Unscheduled, updated last', null, '2024-01-03T00:00:00.000Z'),
        await insert('Later', '2024-03-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z'),
        await insert('Unscheduled, updated first', null, '2024-01-02T00:00:00.000Z'),
        await insert('Sooner', '2024-02-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z'),
        await insert('Latest', '2024-04-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z'),
      ];
      // Pages of two: the second one holds the last unscheduled release and the first scheduled
      const findNames = async (sort: string, filters: Record<string, unknown> = {}) => {
        const pages = await Promise.all(
          [1, 2, 3].map((page) =>
            rq({
              method: 'GET',
              url: '/content-releases',
              qs: { sort, page, pageSize: 2, filters: { id: { $in: ids }, ...filters } },
            })
          )
        );
        pages.forEach((res) => expect(res.statusCode).toBe(200));

        return {
          names: pages.flatMap((res) =>
            res.body.data.map((release: { name: string }) => release.name)
          ),
          pagination: pages[0].body.meta.pagination,
        };
      };

      const unscheduled = ['Unscheduled, updated last', 'Unscheduled, updated first'];
      expect(await findNames('scheduledAt:asc')).toEqual({
        names: [...unscheduled, 'Sooner', 'Later', 'Latest'],
        pagination: { page: 1, pageSize: 2, pageCount: 3, total: 5 },
      });
      expect((await findNames('scheduledAt:desc')).names).toEqual([
        ...unscheduled,
        'Latest',
        'Later',
        'Sooner',
      ]);
      expect(await findNames('scheduledAt:asc', { name: { $ne: 'Later' } })).toEqual({
        names: [...unscheduled, 'Sooner', 'Latest'],
        pagination: { page: 1, pageSize: 2, pageCount: 2, total: 4 },
      });
    });

    test('Find many releases with an entry attached', async () => {
      const createFirstReleaseRes = await createRelease();
      const release = createFirstReleaseRes.body.data;
      await createReleaseAction(release.id, {
        contentType: productUID,
        entryDocumentId: validEntries[3].data.documentId,
        type: 'publish',
      });

      const res = await rq({
        method: 'GET',
        url: `/content-releases/getByDocumentAttached?contentType=${productUID}&entryDocumentId=${validEntries[3].data.documentId}&hasEntryAttached=true`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].name).toBe(release.name);
    });

    test('Find many releases without an entry attached', async () => {
      const createFirstReleaseRes = await createRelease();
      const release = createFirstReleaseRes.body.data;

      const res = await rq({
        method: 'GET',
        url: `/content-releases/getByDocumentAttached?contentType=${productUID}&entryDocumentId=${validEntries[4]}&hasEntryAttached=false`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].name).toBe(release.name);
    });

    test.each([
      ['stored with a locale, looked up without one', 'en', undefined],
      ['stored without a locale, looked up with one', null, 'en'],
    ])(
      'Find the releases of a non-localized entry whose action was %s',
      async (_, storedLocale, queryLocale) => {
        const documentId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('all_or_nothing', [{ documentId }]);
        const otherRelease = (await createRelease()).body.data;
        await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
          where: { release: { id: release.id }, entryDocumentId: documentId },
          data: { locale: storedLocale },
        });

        const findReleases = (hasEntryAttached: boolean) =>
          rq({
            method: 'GET',
            url: '/content-releases/getByDocumentAttached',
            qs: {
              contentType: productUID,
              entryDocumentId: documentId,
              hasEntryAttached,
              ...(queryLocale && { locale: queryLocale }),
            },
          });

        const attached = await findReleases(true);
        expect(attached.statusCode).toBe(200);
        expect(attached.body.data.map(({ id }: { id: number }) => id)).toEqual([release.id]);
        expect(attached.body.data[0].actions).toHaveLength(1);

        const notAttached = await findReleases(false);
        expect(notAttached.statusCode).toBe(200);
        expect(notAttached.body.data.map(({ id }: { id: number }) => id)).toEqual([
          otherRelease.id,
        ]);
      }
    );

    // The list view's Releases column. The Content Manager sends its URL locale for every type.
    test.each([
      ['stored without a locale, mapped with one', null, 'en'],
      ['stored without a locale, mapped without one', null, undefined],
      ['stored with a locale, mapped with one', 'en', 'en'],
      ['stored with a locale, mapped without one', 'en', undefined],
    ])(
      'Map a non-localized entry to its releases when its action was %s',
      async (_, storedLocale, queryLocale) => {
        const documentId = await createProduct({ valid: true });
        const release = await createReleaseWithActions('all_or_nothing', [{ documentId }]);
        await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
          where: { release: { id: release.id }, entryDocumentId: documentId },
          data: { locale: storedLocale },
        });

        const res = await rq({
          method: 'GET',
          url: '/content-releases/mapEntriesToReleases',
          qs: {
            contentTypeUid: productUID,
            documentIds: [documentId],
            ...(queryLocale && { locale: queryLocale }),
          },
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data[documentId]).toEqual([{ id: release.id, name: release.name }]);
      }
    );

    test('Map a localized entry to the releases of the requested locale only', async () => {
      const { documentId } = await documents<{ documentId: string }>(
        ctx.server,
        localizedItemUID,
        'create',
        { data: { name: 'English' }, locale: 'en' }
      );
      await documents(ctx.server, localizedItemUID, 'update', {
        documentId,
        locale: 'fr',
        data: { name: 'Français' },
      });
      const englishRelease = (await createRelease()).body.data;
      const frenchRelease = (await createRelease()).body.data;
      for (const [release, locale] of [
        [englishRelease, 'en'],
        [frenchRelease, 'fr'],
      ]) {
        const res = await rq({
          method: 'POST',
          url: `/content-releases/${release.id}/actions`,
          body: {
            contentType: localizedItemUID,
            entryDocumentId: documentId,
            locale,
            type: 'publish',
          },
        });
        expect(res.statusCode).toBe(201);
      }

      const res = await rq({
        method: 'GET',
        url: '/content-releases/mapEntriesToReleases',
        qs: { contentTypeUid: localizedItemUID, documentIds: [documentId], locale: 'fr' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data[documentId]).toEqual([
        { id: frenchRelease.id, name: frenchRelease.name },
      ]);
    });
  });

  describe('Delete Release', () => {
    test('Delete a release', async () => {
      const createFirstReleaseRes = await createRelease();
      const release = createFirstReleaseRes.body.data;

      const res = await rq({
        method: 'DELETE',
        url: `/content-releases/${release.id}`,
      });

      expect(res.statusCode).toBe(200);
    });

    test('cannot delete a release that does not exist', async () => {
      const res = await rq({
        method: 'DELETE',
        url: '/content-releases/999',
      });

      expect(res.statusCode).toBe(404);
      expect(res.body.error.message).toBe('No release found for id 999');
    });

    test.each([
      ['done', [{ valid: true }]],
      ['partial', [{ valid: true }, { valid: false }]],
    ])('cannot delete a release that ran as %s', async (status, products) => {
      const entries = [];
      for (const product of products) {
        entries.push({ documentId: await createProduct(product) });
      }
      const release = await createReleaseWithActions('allow_partial', entries);
      expect((await publishManually(release.id)).statusCode).toBe(200);
      expect((await getRelease(release.id)).status).toBe(status);

      const res = await rq({ method: 'DELETE', url: `/content-releases/${release.id}` });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe('Release already published');
      expect((await getRelease(release.id)).status).toBe(status);
    });
  });
  describe('Planned entries: why an entry is not publishable', () => {
    const getAction = async (releaseId: number, documentId: string) =>
      (await getActionsByEntry(releaseId))[documentId];

    const fixProduct = (documentId: string) =>
      rq({
        method: 'PUT',
        url: `/content-manager/collection-types/${productUID}/${documentId}`,
        body: { name: 'Fixed product', description: 'Description' },
      });

    test('an invalid entry stores its field errors, without the submitted value, until it is fixed', async () => {
      const invalidId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId: invalidId }]);

      expect(await getAction(release.id, invalidId)).toMatchObject({
        isEntryValid: false,
        reason: {
          validation: {
            errors: [{ path: ['description'], message: INVALID_PRODUCT_RECORDED_MESSAGE }],
          },
        },
      });
      const found = await getRelease(release.id);
      expect(found.status).toBe('blocked');
      expect(found.actions.meta).toEqual({ count: 1, notReadyCount: 1 });

      expect((await fixProduct(invalidId)).statusCode).toBe(200);

      expect(
        await waitFor(async () => (await getAction(release.id, invalidId)).isEntryValid === true)
      ).toBe(true);
      expect((await getAction(release.id, invalidId)).reason).toBeNull();
      expect(await waitFor(async () => (await getRelease(release.id)).status === 'ready')).toBe(
        true
      );
      expect((await getRelease(release.id)).actions.meta).toEqual({ count: 1, notReadyCount: 0 });
    });

    describe('when a draft is discarded', () => {
      // A published product, in a planned all_or_nothing release
      const createPublishedProductInRelease = async () => {
        const documentId = await createProduct({ valid: true });
        await documents(ctx.server, productUID, 'publish', { documentId });
        const release = await createReleaseWithActions('all_or_nothing', [{ documentId }]);

        return { documentId, release };
      };

      test('an invalid draft replaced by its valid published version makes the action valid', async () => {
        const { documentId, release } = await createPublishedProductInRelease();
        await documents(ctx.server, productUID, 'update', {
          documentId,
          data: { description: null },
        });
        expect(await waitFor(async () => (await getRelease(release.id)).status === 'blocked')).toBe(
          true
        );

        await documents(ctx.server, productUID, 'discardDraft', { documentId });

        expect(
          await waitFor(async () => (await getAction(release.id, documentId)).isEntryValid === true)
        ).toBe(true);
        expect((await getAction(release.id, documentId)).reason).toBeNull();
        expect(await waitFor(async () => (await getRelease(release.id)).status === 'ready')).toBe(
          true
        );
      });

      test('a valid draft replaced by an invalid published version stores the reason', async () => {
        const { documentId, release } = await createPublishedProductInRelease();
        // Publishing validates, so make the published version invalid behind its back
        await queryDb(ctx.server, productUID, 'updateMany', {
          where: { documentId, publishedAt: { $notNull: true } },
          data: { description: null },
        });
        expect((await getRelease(release.id)).status).toBe('ready');

        await documents(ctx.server, productUID, 'discardDraft', { documentId });

        expect(
          await waitFor(
            async () => (await getAction(release.id, documentId)).isEntryValid === false
          )
        ).toBe(true);
        expect((await getAction(release.id, documentId)).reason).toEqual({
          validation: {
            errors: [{ path: ['description'], message: INVALID_PRODUCT_RECORDED_MESSAGE }],
          },
        });
        expect(await waitFor(async () => (await getRelease(release.id)).status === 'blocked')).toBe(
          true
        );
      });

      test('an unpublish action stays publishable, whatever the published version', async () => {
        const documentId = await createProduct({ valid: true });
        await documents(ctx.server, productUID, 'publish', { documentId });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId, type: 'unpublish' },
        ]);
        // As stored by an earlier version, which validated unpublish actions too
        await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
          where: { release: release.id },
          data: { isEntryValid: false },
        });
        // An invalid published version replaces the draft
        await queryDb(ctx.server, productUID, 'updateMany', {
          where: { documentId, publishedAt: { $notNull: true } },
          data: { description: null },
        });

        await documents(ctx.server, productUID, 'discardDraft', { documentId });

        expect(
          await waitFor(async () => (await getAction(release.id, documentId)).isEntryValid === true)
        ).toBe(true);
        expect((await getAction(release.id, documentId)).reason).toBeNull();
        expect((await getRelease(release.id)).status).toBe('ready');
      });
    });

    test('a revalidation that checked a draft before a newer save does not store its older result', async () => {
      const documentId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId }]);

      // The revalidation reads the invalid draft, then waits while the draft is fixed
      await run('resetSignals');
      await run('pause', {
        documentId,
        draftCheck: true,
        reached: 'draftChecked',
        resumeOn: 'draftFixed',
        label: 'the draft to be fixed',
      });

      const staleRevalidation = run('callService', {
        service: 'release-action',
        method: 'revalidatePlannedActions',
        args: [{ contentType: productUID, entryDocumentId: documentId }],
      });
      // The suite's clock is frozen: without a tick, the save would keep the draft's `updatedAt`,
      // which tells the revalidation the draft changed
      const frozenAt = Date.now();
      try {
        await run('waitSignal', { name: 'draftChecked', label: 'the draft check' });
        await setSystemTime(frozenAt + 1000);

        // The save's own revalidation stores the fixed draft's result first
        expect((await fixProduct(documentId)).statusCode).toBe(200);
        expect(
          await waitFor(async () => (await getAction(release.id, documentId)).isEntryValid === true)
        ).toBe(true);
      } finally {
        await setSystemTime(frozenAt);
        await run('removePauses', { documentId });
        await run('sendSignal', { name: 'draftFixed' });
      }
      await staleRevalidation;

      expect(await getAction(release.id, documentId)).toMatchObject({
        isEntryValid: true,
        reason: null,
      });
      expect((await getRelease(release.id)).status).toBe('ready');
    });

    test('an unpublish action has no reason and never counts as not ready', async () => {
      const invalidId = await createProduct({ valid: false });
      const unpublishRelease = await createReleaseWithActions('all_or_nothing', [
        { documentId: invalidId, type: 'unpublish' },
      ]);

      const publishRelease = await createReleaseWithActions('all_or_nothing', [
        { documentId: invalidId },
      ]);

      expect(await getAction(unpublishRelease.id, invalidId)).toMatchObject({
        isEntryValid: true,
        reason: null,
      });

      // Each edit revalidates in the background
      expect(await fixProduct(invalidId)).toMatchObject({ statusCode: 200 });
      expect(
        await waitFor(
          async () => (await getAction(publishRelease.id, invalidId)).isEntryValid === true
        )
      ).toBe(true);

      const breakRes = await rq({
        method: 'PUT',
        url: `/content-manager/collection-types/${productUID}/${invalidId}`,
        body: { name: 'Invalid again', description: null },
      });
      expect(breakRes.statusCode).toBe(200);
      expect(
        await waitFor(
          async () => (await getAction(publishRelease.id, invalidId)).isEntryValid === false
        )
      ).toBe(true);

      expect(await getAction(unpublishRelease.id, invalidId)).toMatchObject({
        isEntryValid: true,
        reason: null,
      });
      expect((await getRelease(unpublishRelease.id)).actions.meta).toEqual({
        count: 1,
        notReadyCount: 0,
      });
    });

    test('switching an action to unpublish clears its reason, and back to publish restores it', async () => {
      const invalidId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId: invalidId }]);
      const { id: actionId } = await getAction(release.id, invalidId);

      const changeType = (type: 'publish' | 'unpublish') =>
        rq({
          method: 'PUT',
          url: `/content-releases/${release.id}/actions/${actionId}`,
          body: { type },
        });

      expect((await changeType('unpublish')).statusCode).toBe(200);
      expect(await getAction(release.id, invalidId)).toMatchObject({
        isEntryValid: true,
        reason: null,
      });
      expect((await getRelease(release.id)).actions.meta).toEqual({ count: 1, notReadyCount: 0 });
      // The status is recalculated before the response
      expect((await getRelease(release.id)).status).toBe('ready');

      expect((await changeType('publish')).statusCode).toBe(200);
      expect(await getAction(release.id, invalidId)).toMatchObject({
        isEntryValid: false,
        reason: {
          validation: {
            errors: [{ path: ['description'], message: INVALID_PRODUCT_RECORDED_MESSAGE }],
          },
        },
      });
      expect((await getRelease(release.id)).actions.meta).toEqual({ count: 1, notReadyCount: 1 });
      expect((await getRelease(release.id)).status).toBe('blocked');
    });

    test('the releases list returns the not-ready count of planned releases', async () => {
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: await createProduct({ valid: true }) },
        { documentId: await createProduct({ valid: false }) },
      ]);

      const res = await rq({
        method: 'GET',
        url: '/content-releases',
        qs: { filters: { releasedAt: { $notNull: false } }, pageSize: 100 },
      });

      expect(res.statusCode).toBe(200);
      const listed = res.body.data.find(({ id }: { id: number }) => id === release.id);
      expect(listed.actions.meta).toEqual({ count: 2, notReadyCount: 1 });
    });

    test('the releases of an entry return its validity and reason', async () => {
      const invalidId = await createProduct({ valid: false });
      await createReleaseWithActions('all_or_nothing', [{ documentId: invalidId }]);

      const res = await rq({
        method: 'GET',
        url: '/content-releases/getByDocumentAttached',
        qs: { contentType: productUID, entryDocumentId: invalidId, hasEntryAttached: true },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].actions[0]).toMatchObject({
        type: 'publish',
        isEntryValid: false,
        reason: {
          validation: {
            errors: [{ path: ['description'], message: INVALID_PRODUCT_RECORDED_MESSAGE }],
          },
        },
      });
    });

    test('a client cannot set the validity, reason or outcome of an action it adds', async () => {
      const invalidId = await createProduct({ valid: false });
      const release = (await createRelease()).body.data;

      const res = await rq({
        method: 'POST',
        url: `/content-releases/${release.id}/actions`,
        body: {
          contentType: productUID,
          entryDocumentId: invalidId,
          type: 'publish',
          isEntryValid: true,
          reason: { error: { name: 'Injected' } },
          outcome: 'published',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(await getAction(release.id, invalidId)).toMatchObject({
        isEntryValid: false,
        outcome: null,
        reason: { validation: expect.any(Object) },
      });
    });

    describe('with a required review stage', () => {
      let workflow: Response['body'];

      const getStageReason = async (releaseId: number, documentId: string) =>
        (await getAction(releaseId, documentId)).reason?.stage;

      beforeAll(async () => {
        const res = await rq({
          method: 'POST',
          url: '/review-workflows/workflows?populate=*',
          body: {
            data: {
              name: `planned-reason-${Math.random().toString(36)}`,
              contentTypes: [reviewItemUID],
              stages: [{ name: 'Review' }, { name: 'Done' }],
              stageRequiredToPublishName: 'Done',
            },
          },
        });
        expect(res.statusCode).toBe(201);
        workflow = res.body.data;
      });

      afterAll(async () => {
        await rq({ method: 'DELETE', url: `/review-workflows/workflows/${workflow.id}` });
      });

      test('an entry not at the required stage stores both stages, until it reaches it', async () => {
        const { data } = await createEntry(reviewItemUID, { name: 'Review item' });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: data.documentId, contentType: reviewItemUID },
        ]);

        expect(await getStageReason(release.id, data.documentId)).toMatchObject({
          entryStage: { name: 'Review' },
          requiredStage: { name: 'Done' },
        });

        const stageRes = await rq({
          method: 'PUT',
          url: `/review-workflows/content-manager/collection-types/${reviewItemUID}/${data.documentId}/stage`,
          body: { data: { id: workflow.stages[1].id } },
        });
        expect(stageRes.statusCode).toBe(200);

        expect(
          await waitFor(
            async () => (await getAction(release.id, data.documentId)).isEntryValid === true
          )
        ).toBe(true);
        expect((await getAction(release.id, data.documentId)).reason).toBeNull();
      });

      test('changing the required stage updates the stored reason and the release status', async () => {
        const { data } = await createEntry(reviewItemUID, { name: 'Review item' });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: data.documentId, contentType: reviewItemUID },
        ]);
        expect((await getRelease(release.id)).status).toBe('blocked');

        const updateRes = await rq({
          method: 'PUT',
          url: `/review-workflows/workflows/${workflow.id}?populate=*`,
          body: { data: { stageRequiredToPublishName: 'Review' } },
        });
        expect(updateRes.statusCode).toBe(200);

        // Revalidated once the workflow change commits, after the response
        expect(await waitFor(async () => (await getRelease(release.id)).status === 'ready')).toBe(
          true
        );
        expect(await getAction(release.id, data.documentId)).toMatchObject({
          isEntryValid: true,
          reason: null,
        });

        await rq({
          method: 'PUT',
          url: `/review-workflows/workflows/${workflow.id}?populate=*`,
          body: { data: { stageRequiredToPublishName: 'Done' } },
        });
      });
    });
  });
  describe('Planned entries: review workflow changes', () => {
    const createdWorkflowIds: number[] = [];

    const createWorkflow = async (data: Record<string, unknown>) => {
      const res = await rq({
        method: 'POST',
        url: '/review-workflows/workflows?populate=*',
        body: { data: { name: `release-wf-${Math.random().toString(36)}`, ...data } },
      });
      expect(res.statusCode).toBe(201);
      createdWorkflowIds.push(res.body.data.id);

      return res.body.data;
    };

    const getPublishAction = async (releaseId: number, documentId: string) =>
      (await getActionsByEntry(releaseId))[documentId];

    const createBlockedRelease = async () => {
      const { data } = await createEntry(reviewItemUID, { name: 'Review item' });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: data.documentId, contentType: reviewItemUID },
      ]);
      expect((await getRelease(release.id)).status).toBe('blocked');

      return { release, documentId: data.documentId };
    };

    afterEach(async () => {
      for (const id of createdWorkflowIds.splice(0)) {
        await rq({ method: 'DELETE', url: `/review-workflows/workflows/${id}` });
      }
    });

    test('deleting the stage an entry is at moves it, and updates its reason and the release status', async () => {
      const workflow = await createWorkflow({
        contentTypes: [reviewItemUID],
        stages: [{ name: 'Review' }, { name: 'Done' }],
        stageRequiredToPublishName: 'Done',
      });
      const { release, documentId } = await createBlockedRelease();

      const done = workflow.stages.find(({ name }: { name: string }) => name === 'Done');
      const res = await rq({
        method: 'PUT',
        url: `/review-workflows/workflows/${workflow.id}?populate=*`,
        body: {
          data: { stages: [{ id: done.id, name: 'Done' }], stageRequiredToPublishName: 'Done' },
        },
      });
      expect(res.statusCode).toBe(200);

      // Revalidated once the workflow change commits, after the response
      expect(await waitFor(async () => (await getRelease(release.id)).status === 'ready')).toBe(
        true
      );
      expect(await getPublishAction(release.id, documentId)).toMatchObject({
        isEntryValid: true,
        reason: null,
      });
    });

    test('a new workflow without a required stage that takes the content type over unblocks its entries', async () => {
      await createWorkflow({
        contentTypes: [reviewItemUID],
        stages: [{ name: 'Review' }, { name: 'Done' }],
        stageRequiredToPublishName: 'Done',
      });
      const { release, documentId } = await createBlockedRelease();

      await createWorkflow({ contentTypes: [reviewItemUID], stages: [{ name: 'Draft' }] });

      expect(await waitFor(async () => (await getRelease(release.id)).status === 'ready')).toBe(
        true
      );
      expect(await getPublishAction(release.id, documentId)).toMatchObject({
        isEntryValid: true,
        reason: null,
      });
    });

    // Each test holds one transaction open while another runs: SQLite's single connection would
    // run them one after the other, so the interleaving can't happen there
    describe.skipIf(databaseClient === 'sqlite')('while other transactions run', () => {
      const WORKFLOW_MODEL_UID = 'plugin::review-workflows.workflow';

      // The signals live in the server (server/releases.js), and a wait fails the test after a
      // while, instead of hanging it on a lock wait
      beforeEach(async () => {
        await run('resetSignals');
      });

      test("a workflow change during a scheduled run doesn't stop the run", async () => {
        await createWorkflow({ contentTypes: [reviewItemUID], stages: [{ name: 'Review' }] });
        // Published, then edited: the run replaces the published version
        const { data } = await createEntry(reviewItemUID, { name: 'Version 1' });
        const { documentId } = data;
        await documents(ctx.server, reviewItemUID, 'publish', { documentId });
        await documents(ctx.server, reviewItemUID, 'update', {
          documentId,
          data: { name: 'Version 2' },
        });
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId, contentType: reviewItemUID },
        ]);

        // The run holds the release lock here, and hasn't written the entry yet
        await run('pause', {
          documentId,
          reached: 'runPublishing',
          resumeOn: 'stagesMoved',
          label: 'the workflow change',
        });
        // The workflow's transaction has moved the entries' stages here, and goes on
        await run('signalOnLifecycle', {
          model: WORKFLOW_MODEL_UID,
          lifecycle: 'afterCreate',
          send: 'stagesMoved',
        });

        try {
          const scheduledRun = runScheduled(release.id);
          await run('waitSignal', { name: 'runPublishing', label: 'the run' });

          // Takes the content type over: every entry moves to the new workflow's first stage
          const [released] = await Promise.all([
            scheduledRun,
            createWorkflow({ contentTypes: [reviewItemUID], stages: [{ name: 'Draft' }] }),
          ]);
          expect(released.status).toBe('done');
        } finally {
          await run('stopLifecycleSignal');
          await run('removePauses', { documentId });
        }

        const published = await documents<{ name: string }>(ctx.server, reviewItemUID, 'findOne', {
          documentId,
          status: 'published',
        });
        expect(published.name).toBe('Version 2');
      });

      test('an entry added during a workflow change keeps the release blocked', async () => {
        const workflow = await createWorkflow({
          contentTypes: [reviewItemUID],
          stages: [{ name: 'Review' }, { name: 'Done' }],
          stageRequiredToPublishName: 'Done',
        });
        // Not at the required stage, but valid
        const { release, documentId } = await createBlockedRelease();
        // Too short a code to publish, whatever the stage
        const { data: invalid } = await createEntry(reviewItemUID, {
          name: 'Invalid',
          code: 'ab',
        });

        // Inside the workflow's transaction, after its first reads
        await run('signalOnLifecycle', {
          model: WORKFLOW_MODEL_UID,
          lifecycle: 'afterUpdate',
          send: 'workflowWritten',
          resumeOn: 'entryAdded',
          label: 'the entry to be added',
        });

        try {
          // The entry is now at the required stage: its action becomes publishable
          const workflowChange = rq({
            method: 'PUT',
            url: `/review-workflows/workflows/${workflow.id}?populate=*`,
            body: { data: { stageRequiredToPublishName: 'Review' } },
          });
          await run('waitSignal', { name: 'workflowWritten', label: 'the workflow change' });

          const res = await createReleaseAction(release.id, {
            contentType: reviewItemUID,
            entryDocumentId: invalid.documentId,
            type: 'publish',
          });
          expect(res.statusCode).toBe(201);
          await run('sendSignal', { name: 'entryAdded' });

          expect((await workflowChange).statusCode).toBe(200);
        } finally {
          await run('stopLifecycleSignal');
        }

        // Revalidated once the workflow change commits, after the response
        expect(
          await waitFor(
            async () => (await getPublishAction(release.id, documentId)).isEntryValid === true
          )
        ).toBe(true);
        // The added entry still can't be published
        expect((await getRelease(release.id)).status).toBe('blocked');
      });
    });
  });

  describe('Overdue releases', () => {
    const RELEASE_UID: UID.ContentType = 'plugin::content-releases.release';
    const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60 * 1000);

    const sweep = () => run<Array<{ id: number }>>('freezeOverdueReleases');

    beforeAll(async () => {
      await run('removeCron', { name: 'content-releases::freezeOverdueReleases' });
    });

    const setReleaseState = (id: number, data: Record<string, unknown>) =>
      queryDb(ctx.server, RELEASE_UID, 'update', { where: { id }, data });

    const sweepListeningToWebhooks = async (releaseId: number) => {
      const onPublishEvent = await watchEvents('releases.publish');
      const stopListening = onPublishEvent.stop;

      try {
        await sweep();
      } finally {
        await stopListening();
      }

      return (await onPublishEvent.calls())
        .map(([payload]) => payload)
        .filter((payload) => payload.release?.id === releaseId);
    };

    test('a release whose scheduled time passed is frozen as failed, and nothing is published', async () => {
      const productId = await createProduct({ valid: true });
      const invalidId = await createProduct({ valid: false });
      const release = await createReleaseWithActions('allow_partial', [
        { documentId: productId },
        { documentId: invalidId },
      ]);
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-10) });

      const webhooks = await sweepListeningToWebhooks(release.id);

      expect(await getRelease(release.id)).toMatchObject({
        status: 'failed',
        releasedAt: expect.any(String),
        failureReason: 'missed_schedule',
        totalPublishedEntries: 0,
        totalUnpublishedEntries: 0,
        totalSkippedEntries: 2,
      });
      expect(await hasPublishedVersion(productUID, productId)).toBe(false);

      const actions = await getActionsByEntry(release.id);
      expect(actions[productId]).toMatchObject({
        outcome: 'skipped_missed',
        isEntryValid: true,
        reason: null,
      });
      expect(actions[invalidId]).toMatchObject({
        outcome: 'skipped_missed',
        isEntryValid: false,
        reason: { validation: { errors: [expect.objectContaining({ path: ['description'] })] } },
      });

      expect(webhooks).toHaveLength(1);
      expect(webhooks[0]).toMatchObject({
        isPublished: false,
        error: { name: 'MissedSchedule' },
        release: {
          id: release.id,
          status: 'failed',
          failureReason: 'missed_schedule',
          totalSkippedEntries: 2,
        },
      });
    });

    test('an empty release whose scheduled time passed ends done, as its run would have', async () => {
      const release = (await createRelease()).body.data;
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-10) });

      const webhooks = await sweepListeningToWebhooks(release.id);

      expect(await getRelease(release.id)).toMatchObject({
        status: 'done',
        releasedAt: expect.any(String),
        failureReason: null,
        totalPublishedEntries: 0,
        totalUnpublishedEntries: 0,
        totalSkippedEntries: 0,
      });
      expect(webhooks).toHaveLength(1);
      expect(webhooks[0]).toMatchObject({
        isPublished: true,
        release: { id: release.id, status: 'done' },
      });
    });

    test('two nodes sweeping at once freeze and report a release once', async () => {
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: true }) },
      ]);
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-10) });

      const onPublishEvent = await watchEvents('releases.publish');
      const stopListening = onPublishEvent.stop;
      try {
        // Each node has its own scheduling service (server/releases.js `sweepWithTwoNodes`)
        const [first, second] = await run<Array<Array<{ id: number }>>>('sweepWithTwoNodes');

        expect([...first, ...second].filter((frozen) => frozen.id === release.id)).toHaveLength(1);
      } finally {
        await stopListening();
      }

      expect(
        (await onPublishEvent.calls()).filter(([payload]) => payload.release?.id === release.id)
      ).toHaveLength(1);
      expect(await getRelease(release.id)).toMatchObject({ totalSkippedEntries: 1 });
    });

    test.each([
      ['overdue', -10],
      ['scheduled in the future', 60],
      ['not scheduled', null],
    ])(
      'a release that failed before the upgrade (%s) is frozen by the sweep, without a webhook',
      async (_, offset) => {
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: await createProduct({ valid: false }) },
        ]);
        await setReleaseState(release.id, {
          status: 'failed',
          ...(offset === null ? {} : { scheduledAt: minutesFromNow(offset) }),
        });

        const webhooks = await sweepListeningToWebhooks(release.id);

        expect(await getRelease(release.id)).toMatchObject({
          status: 'failed',
          releasedAt: expect.any(String),
          failureReason: 'failed_before_upgrade',
          totalPublishedEntries: 0,
          totalUnpublishedEntries: 0,
          totalSkippedEntries: 1,
        });
        expect(Object.values(await getActionsByEntry(release.id))).toEqual([
          expect.objectContaining({ outcome: 'skipped_missed' }),
        ]);
        expect(webhooks).toHaveLength(0);
      }
    );

    test.each([
      ['overdue by less than the grace period', -2],
      ['scheduled in the future', 60],
      ['not scheduled', null],
    ])('a planned release %s is left as it is', async (_, offset) => {
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: true }) },
      ]);
      await setReleaseState(
        release.id,
        offset === null ? {} : { scheduledAt: minutesFromNow(offset) }
      );

      await sweep();

      expect(await getRelease(release.id)).toMatchObject({
        status: 'ready',
        releasedAt: null,
        failureReason: null,
      });
    });

    test('two nodes booting run a release overdue by less than the grace period once', async () => {
      const productId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId: productId }]);
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-2) });

      const onPublishEvent = await watchEvents('releases.publish');
      const stopListening = onPublishEvent.stop;
      try {
        // Each node has its own scheduling service, and boots as bootstrap does: sweep, then sync
        // (server/releases.js `bootTwoNodes`)
        await run('bootTwoNodes');
      } finally {
        await stopListening();
      }

      expect(await getRelease(release.id)).toMatchObject({ status: 'done', failureReason: null });
      expect(await hasPublishedVersion(productUID, productId)).toBe(true);
      expect(
        (await onPublishEvent.calls()).filter(([payload]) => payload.release?.id === release.id)
      ).toEqual([[expect.objectContaining({ isPublished: true })]]);
    });

    test('a release overdue by less than the grace period can still be published by hand', async () => {
      const productId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId: productId }]);
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-2) });

      expect((await publishManually(release.id)).statusCode).toBe(200);
      expect(await getRelease(release.id)).toMatchObject({ status: 'done', failureReason: null });
      expect(await hasPublishedVersion(productUID, productId)).toBe(true);
    });

    test('a release that ran normally has no failure reason', async () => {
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: true }) },
      ]);

      expect((await publishManually(release.id)).statusCode).toBe(200);
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-10) });
      await sweep();

      expect(await getRelease(release.id)).toMatchObject({
        status: 'done',
        failureReason: null,
        totalPublishedEntries: 1,
        totalSkippedEntries: 0,
      });
    });

    test('a frozen release refuses a reschedule and a delete, and stays as the sweep left it', async () => {
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: await createProduct({ valid: true }) },
      ]);
      await setReleaseState(release.id, { scheduledAt: minutesFromNow(-10) });
      await sweep();
      const frozen = await getRelease(release.id);
      expect(frozen).toMatchObject({ status: 'failed', failureReason: 'missed_schedule' });

      const rescheduled = await rq({
        method: 'PUT',
        url: `/content-releases/${release.id}`,
        body: { name: frozen.name, scheduledAt: minutesFromNow(60), timezone: 'Europe/Paris' },
      });
      const deleted = await rq({ method: 'DELETE', url: `/content-releases/${release.id}` });

      expect(rescheduled.statusCode).toBe(400);
      expect(rescheduled.body.error.message).toBe('Release already published');
      expect(deleted.statusCode).toBe(400);
      expect(deleted.body.error.message).toBe('Release already published');
      expect(await getRelease(release.id)).toMatchObject({
        status: 'failed',
        scheduledAt: frozen.scheduledAt,
        releasedAt: frozen.releasedAt,
      });
    });

    // The last item names the write that fails (server/releases.js `FREEZE_WRITES`):
    // `outcomeSkippedMissed` is `data.outcome === 'skipped_missed'`, `failureReason` is a data
    // with a `failureReason`
    test.each([
      [
        "the entries' outcomes",
        'beforeUpdateMany',
        'plugin::content-releases.release-action',
        'outcomeSkippedMissed',
      ],
      ['the release', 'beforeUpdate', RELEASE_UID, 'failureReason'],
    ])(
      'a release whose freeze fails writing %s is left planned, and frozen by the next sweep',
      async (_, lifecycle, model, isFreezeWrite) => {
        const release = await createReleaseWithActions('all_or_nothing', [
          { documentId: await createProduct({ valid: true }) },
        ]);
        await setReleaseState(release.id, { scheduledAt: minutesFromNow(-10) });

        await run('failNextFreezeWrite', { model, lifecycle, when: isFreezeWrite });

        try {
          await sweep();
          expect(await run('isFreezeWriteFailurePending')).toBe(false);
          expect(await getRelease(release.id)).toMatchObject({
            status: 'ready',
            releasedAt: null,
            failureReason: null,
            totalSkippedEntries: null,
          });
          expect(Object.values(await getActionsByEntry(release.id))).toEqual([
            expect.objectContaining({ outcome: null }),
          ]);

          await sweep();
          expect(await getRelease(release.id)).toMatchObject({
            status: 'failed',
            failureReason: 'missed_schedule',
            totalSkippedEntries: 1,
          });
          expect(Object.values(await getActionsByEntry(release.id))).toEqual([
            expect.objectContaining({ outcome: 'skipped_missed' }),
          ]);
        } finally {
          await run('stopFailingFreezeWrites');
        }
      }
    );
  });

  describe('Delete an entry that is in a release', () => {
    const getActions = (releaseId: number) =>
      queryDb<Array<{ entryDocumentId: string; locale: string | null }>>(
        ctx.server,
        'plugin::content-releases.release-action',
        'findMany',
        {
          where: { release: { id: releaseId } },
        }
      );

    // A document with an `en` and a `fr` locale, both in one release
    const createLocalizedItemInRelease = async () => {
      const { documentId } = await documents<{ documentId: string }>(
        ctx.server,
        localizedItemUID,
        'create',
        {
          data: { name: 'English' },
          locale: 'en',
        }
      );
      await documents(ctx.server, localizedItemUID, 'update', {
        documentId,
        locale: 'fr',
        data: { name: 'Français' },
      });

      const release = (await createRelease()).body.data;
      for (const locale of ['en', 'fr']) {
        const res = await rq({
          method: 'POST',
          url: `/content-releases/${release.id}/actions`,
          body: {
            contentType: localizedItemUID,
            entryDocumentId: documentId,
            locale,
            type: 'publish',
          },
        });
        expect(res.statusCode).toBe(201);
      }

      return { documentId, release };
    };

    test('deleting a non-localized entry takes it out of the release', async () => {
      const keptId = await createProduct({ valid: true });
      const deletedId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [
        { documentId: keptId },
        { documentId: deletedId },
      ]);

      const deleteRes = await rq({
        method: 'DELETE',
        url: `/content-manager/collection-types/${productUID}/${deletedId}`,
      });
      expect(deleteRes.statusCode).toBe(200);

      expect(await waitFor(async () => (await getActions(release.id)).length === 1)).toBe(true);
      expect((await getActions(release.id))[0].entryDocumentId).toBe(keptId);

      const publishRes = await publishManually(release.id);
      expect(publishRes.statusCode).toBe(200);
      expect(publishRes.body.data.status).toBe('done');
    });

    test('bulk deleting non-localized entries takes them out of their releases', async () => {
      const keptId = await createProduct({ valid: true });
      const deletedIds = [
        await createProduct({ valid: true }),
        await createProduct({ valid: true }),
      ];
      const release = await createReleaseWithActions(
        'all_or_nothing',
        [keptId, ...deletedIds].map((documentId) => ({ documentId }))
      );
      const emptiedRelease = await createReleaseWithActions('all_or_nothing', [
        { documentId: deletedIds[0] },
      ]);

      const deleteRes = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${productUID}/actions/bulkDelete`,
        body: { documentIds: deletedIds },
      });
      expect(deleteRes.statusCode).toBe(200);
      expect(deleteRes.body.count).toBe(2);

      expect(await waitFor(async () => (await getActions(release.id)).length === 1)).toBe(true);
      expect((await getActions(release.id))[0].entryDocumentId).toBe(keptId);

      expect(
        await waitFor(async () => (await getRelease(emptiedRelease.id)).status === 'empty')
      ).toBe(true);
      expect(await getActions(emptiedRelease.id)).toHaveLength(0);
    });

    // deleteMany outside the document service (e.g. deleting a locale) goes through a lifecycle
    test('a raw deleteMany takes a non-localized entry out, whatever the locale of its action', async () => {
      const deletedId = await createProduct({ valid: true });
      const release = await createReleaseWithActions('all_or_nothing', [{ documentId: deletedId }]);
      // Before 5.62, the Content Manager stored its URL locale on non-localized actions
      await queryDb(ctx.server, 'plugin::content-releases.release-action', 'updateMany', {
        where: { release: { id: release.id }, entryDocumentId: deletedId },
        data: { locale: 'en' },
      });

      await queryDb(ctx.server, productUID, 'deleteMany', { where: { documentId: deletedId } });

      expect(await waitFor(async () => (await getActions(release.id)).length === 0)).toBe(true);
    });

    test('deleting one locale of a localized entry only takes that locale out', async () => {
      const { documentId, release } = await createLocalizedItemInRelease();

      const deleteRes = await rq({
        method: 'DELETE',
        url: `/content-manager/collection-types/${localizedItemUID}/${documentId}`,
        qs: { locale: 'fr' },
      });
      expect(deleteRes.statusCode).toBe(200);

      expect(await waitFor(async () => (await getActions(release.id)).length === 1)).toBe(true);
      expect((await getActions(release.id))[0].locale).toBe('en');
    });

    test('deleting a localized entry without a locale takes the default locale out', async () => {
      const { documentId, release } = await createLocalizedItemInRelease();

      await documents(ctx.server, localizedItemUID, 'delete', { documentId });

      expect(await waitFor(async () => (await getActions(release.id)).length === 1)).toBe(true);
      expect((await getActions(release.id))[0].locale).toBe('fr');
    });
  });
});
