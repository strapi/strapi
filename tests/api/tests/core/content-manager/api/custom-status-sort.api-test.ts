import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const uid = 'api::status-check.status-check';
const model: ContentTypeDefinition = {
  displayName: 'Status check',
  singularName: 'status-check',
  pluralName: 'status-checks',
  draftAndPublish: false,
  attributes: { title: { type: 'string' }, status: { type: 'string' } },
};
const legacyUid = 'api::legacy-status-check.legacy-status-check';
const legacyModel: ContentTypeDefinition = {
  displayName: 'Legacy status check',
  singularName: 'legacy-status-check',
  pluralName: 'legacy-status-checks',
  draftAndPublish: true,
  attributes: { title: { type: 'string' }, status: { type: 'string' } },
};
const restrictedRole = {
  name: 'Status restricted',
  code: 'status-restricted',
  permissions: [
    {
      action: 'plugin::content-manager.explorer.read',
      subject: uid,
      properties: { fields: ['title'] },
    },
    {
      action: 'plugin::content-manager.explorer.read',
      subject: legacyUid,
      properties: { fields: ['title'] },
    },
  ],
};
const restrictedUser = {
  firstname: 'Restricted',
  lastname: 'User',
  email: 'status.restricted@strapi.io',
  password: 'Restricted123',
  roles: [restrictedRole.code],
};
const entries = [
  { title: 'Pending', status: 'pending' },
  { title: 'Confirmed first', status: 'confirmed' },
  { title: 'Canceled', status: 'canceled' },
  { title: 'Confirmed second', status: 'confirmed' },
];

describe('custom status sorting', () => {
  let ctx: TestApp;
  let admin: Rq;
  let restricted: Rq;
  let api: Rq;
  const url = `/content-manager/collection-types/${uid}`;
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-custom-status-review',
      scaffold(app) {
        scaffoldContentType(app, model);
        scaffoldContentType(app, legacyModel);
      },
      seed: {
        adminRoles: [restrictedRole],
        adminUsers: [SUPER_ADMIN, restrictedUser],
        entries: [
          ...entries.map((data) => ({ uid, data })),
          { uid: legacyUid, data: { title: 'Published', status: 'apple' }, status: 'published' },
          { uid: legacyUid, data: { title: 'Draft', status: 'zebra' }, status: 'draft' },
        ],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });
    admin = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    restricted = asRq(await createAdminClient(ctx.server, restrictedUser));
    api = asRq(createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey }));
  });
  afterAll(stopAllServers);

  test.each([
    ['asc', ['Canceled', 'Confirmed first', 'Confirmed second', 'Pending']],
    ['desc', ['Pending', 'Confirmed first', 'Confirmed second', 'Canceled']],
  ])('REST sorts the custom status %s with id as tie-breaker', async (direction, expected) => {
    const res = await api.get('/status-checks', {
      qs: { sort: [`status:${direction}`, 'id:asc'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.map((entry: { title: string }) => entry.title)).toEqual(expected);
  });

  test('REST paginates after sorting', async () => {
    const res = await api.get('/status-checks', {
      qs: { sort: ['status:asc', 'id:asc'], pagination: { page: 2, pageSize: 2 } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.map((entry: { title: string }) => entry.title)).toEqual([
      'Confirmed second',
      'Pending',
    ]);
  });

  test('Content Manager sorts for an authorized user', async () => {
    const res = await admin.get(url, { qs: { sort: 'status:asc,id:asc' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.results.map((entry: { title: string }) => entry.title)).toEqual([
      'Canceled',
      'Confirmed first',
      'Confirmed second',
      'Pending',
    ]);
  });

  test('Content Manager sorts a readable custom status without an explicit direction', async () => {
    const implicit = await admin.get(url, { qs: { sort: 'status' } });
    const explicit = await admin.get(url, { qs: { sort: 'status:asc' } });

    expect(implicit.statusCode).toBe(200);
    expect(explicit.statusCode).toBe(200);
    const titles = implicit.body.results.map((entry: { title: string }) => entry.title);
    expect(titles).toEqual(explicit.body.results.map((entry: { title: string }) => entry.title));
    expect(titles).toHaveLength(4);
    expect(titles[0]).toBe('Canceled');
    expect(titles[3]).toBe('Pending');
    expect(titles.slice(1, 3)).toEqual(
      expect.arrayContaining(['Confirmed first', 'Confirmed second'])
    );
  });

  test.each([
    ['asc', ['Draft', 'Published']],
    ['desc', ['Published', 'Draft']],
  ])('legacy Content Manager sorts publication status %s', async (direction, expected) => {
    const res = await admin.get(`/content-manager/collection-types/${legacyUid}`, {
      qs: { sort: `status:${direction}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.results.map((entry: { title: string }) => entry.title)).toEqual(expected);
  });

  test.each([{ sort: 'status' }, { sort: ['status'] }])(
    'legacy Content Manager accepts directionless status sort $sort',
    async ({ sort }) => {
      const res = await admin.get(`/content-manager/collection-types/${legacyUid}`, {
        qs: { sort },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.results.map((entry: { title: string }) => entry.title)).toEqual([
        'Draft',
        'Published',
      ]);
    }
  );

  test.each([{ sort: 'status' }, { sort: ['status'] }])(
    'legacy publication status sort $sort works when the custom status field is unreadable',
    async ({ sort }) => {
      const legacyUrl = `/content-manager/collection-types/${legacyUid}`;
      const baseline = await restricted.get(legacyUrl, { qs: { sort: 'id:asc' } });
      const res = await restricted.get(legacyUrl, { qs: { sort } });

      expect(baseline.statusCode).toBe(200);
      expect(baseline.body.results.map((entry: { title: string }) => entry.title)).toEqual([
        'Published',
        'Draft',
      ]);
      expect(res.statusCode).toBe(200);
      expect(res.body.results.map((entry: { title: string }) => entry.title)).toEqual([
        'Draft',
        'Published',
      ]);
    }
  );

  test.each(['id', 'documentId'])('Content Manager accepts directionless %s sort', async (sort) => {
    const implicit = await admin.get(url, { qs: { sort } });
    const explicit = await admin.get(url, { qs: { sort: `${sort}:asc` } });
    const descending = await admin.get(url, { qs: { sort: `${sort}:desc` } });
    expect(implicit.statusCode).toBe(200);
    const ids = (response: typeof implicit) =>
      response.body.results.map((entry: { documentId: string }) => entry.documentId);
    expect(ids(implicit)).toEqual(ids(explicit));
    expect(ids(implicit)).toEqual([...ids(descending)].reverse());
  });

  test('Content Manager drops directionless restricted status while keeping documentId sort', async () => {
    const baseline = await restricted.get(url, { qs: { sort: 'documentId:asc' } });
    const res = await restricted.get(url, { qs: { sort: 'status,documentId' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.results.map((entry: { documentId: string }) => entry.documentId)).toEqual(
      baseline.body.results.map((entry: { documentId: string }) => entry.documentId)
    );
  });

  test.each(['asc', 'desc'])('Content Manager removes a restricted %s sort', async (direction) => {
    const baseline = await restricted.get(url, { qs: { sort: 'id:asc' } });
    const res = await restricted.get(url, { qs: { sort: `status:${direction},id:asc` } });
    expect(res.statusCode).toBe(200);
    expect(res.body.results.map((entry: { title: string }) => entry.title)).toEqual(
      baseline.body.results.map((entry: { title: string }) => entry.title)
    );
  });

  test.each(['asc', 'desc'])(
    'Content Manager removes a restricted single %s sort',
    async (direction) => {
      const baseline = await restricted.get(url);
      const res = await restricted.get(url, { qs: { sort: `status:${direction}` } });
      expect(res.statusCode).toBe(200);
      expect(res.body.results.map((entry: { title: string }) => entry.title)).toEqual(
        baseline.body.results.map((entry: { title: string }) => entry.title)
      );
    }
  );
});
