import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * Records the runtime shape of the rows of `meta.availableStatus`, the other publication status of
 * a document, as the collection-types `findOne` admin route returns them. A localized content type
 * reads them through the full metadata path, a non-localized one through the status-only path.
 */
const UID_LOCALIZED: UID.ContentType = 'api::localized-article.localized-article';
const UID_PLAIN: UID.ContentType = 'api::plain-article.plain-article';

const localizedModel: ContentTypeDefinition = {
  attributes: {
    title: { type: 'string' },
  },
  pluginOptions: { i18n: { localized: true } },
  draftAndPublish: true,
  displayName: 'Localized article',
  singularName: 'localized-article',
  pluralName: 'localized-articles',
  description: '',
};

const plainModel: ContentTypeDefinition = {
  attributes: {
    title: { type: 'string' },
  },
  draftAndPublish: true,
  displayName: 'Plain article',
  singularName: 'plain-article',
  pluralName: 'plain-articles',
  description: '',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('CM API - availableStatus rows', () => {
  let ctx: TestApp;
  let rq: Rq;

  const createAndPublish = async (uid: UID.ContentType, query: Record<string, string> = {}) => {
    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${uid}`,
      qs: query,
      body: { title: 'created through the admin' },
    });
    expect(created.statusCode).toBe(201);

    const { documentId } = created.body.data;
    const published = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${uid}/${documentId}/actions/publish`,
      qs: query,
    });
    expect(published.statusCode).toBe(200);

    return documentId as Data.DocumentID;
  };

  const findOne = async (
    uid: UID.ContentType,
    documentId: Data.DocumentID,
    query: Record<string, string>
  ) => {
    const res = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${uid}/${documentId}`,
      qs: query,
    });
    expect(res.statusCode).toBe(200);
    return res.body;
  };

  // The status-only path (non-localized) and the full path (localized) return the same author keys.
  const USER_KEYS = ['email', 'firstname', 'id', 'lastname', 'username'];

  const expectAdminUser = (user: Record<string, unknown>, keys: string[]) => {
    expect(Object.keys(user).sort()).toEqual(keys);
    expect(user).toMatchObject({
      id: expect.any(Number),
      firstname: expect.any(String),
      lastname: expect.any(String),
      email: expect.any(String),
    });
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-available-status-row',
      scaffold(app) {
        scaffoldContentType(app, localizedModel);
        scaffoldContentType(app, plainModel);
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  describe('localized content type', () => {
    let documentId: Data.DocumentID;

    beforeAll(async () => {
      documentId = await createAndPublish(UID_LOCALIZED, { locale: 'en' });
    });

    test('the draft lists its published version', async () => {
      const { meta } = await findOne(UID_LOCALIZED, documentId, { locale: 'en' });

      expect(meta.availableStatus).toHaveLength(1);
      const [row] = meta.availableStatus;

      expect(Object.keys(row).sort()).toEqual(
        [
          'createdAt',
          'createdBy',
          'documentId',
          'id',
          'locale',
          'publishedAt',
          'updatedAt',
          'updatedBy',
        ].sort()
      );
      expect(row.id).toEqual(expect.any(Number));
      expect(row.documentId).toBe(documentId);
      expect(row.locale).toBe('en');
      expect(row.createdAt).toMatch(ISO_DATE);
      expect(row.updatedAt).toMatch(ISO_DATE);
      expect(row.publishedAt).toMatch(ISO_DATE);
      expectAdminUser(row.createdBy, USER_KEYS);
      expectAdminUser(row.updatedBy, USER_KEYS);
    });

    test('the published version lists its draft, whose publishedAt is null', async () => {
      const { meta } = await findOne(UID_LOCALIZED, documentId, {
        locale: 'en',
        status: 'published',
      });

      expect(meta.availableStatus).toHaveLength(1);
      const [row] = meta.availableStatus;

      expect(row.locale).toBe('en');
      expect(row.publishedAt).toBeNull();
      expect(row.createdAt).toMatch(ISO_DATE);
      expect(row.updatedAt).toMatch(ISO_DATE);
    });
  });

  describe('non-localized content type', () => {
    let documentId: Data.DocumentID;

    beforeAll(async () => {
      documentId = await createAndPublish(UID_PLAIN);
    });

    test('the draft lists its published version, whose locale is null', async () => {
      const { meta } = await findOne(UID_PLAIN, documentId, {});

      expect(meta.availableStatus).toHaveLength(1);
      const [row] = meta.availableStatus;

      expect(Object.keys(row).sort()).toEqual(
        [
          'createdAt',
          'createdBy',
          'documentId',
          'id',
          'locale',
          'publishedAt',
          'updatedAt',
          'updatedBy',
        ].sort()
      );
      expect(row.id).toEqual(expect.any(Number));
      expect(row.documentId).toBe(documentId);
      expect(row.locale).toBeNull();
      expect(row.createdAt).toMatch(ISO_DATE);
      expect(row.updatedAt).toMatch(ISO_DATE);
      expect(row.publishedAt).toMatch(ISO_DATE);
      expectAdminUser(row.createdBy, USER_KEYS);
      expectAdminUser(row.updatedBy, USER_KEYS);
    });

    test('the published version lists its draft, whose publishedAt is null', async () => {
      const { meta } = await findOne(UID_PLAIN, documentId, { status: 'published' });

      expect(meta.availableStatus).toHaveLength(1);
      const [row] = meta.availableStatus;

      expect(row.locale).toBeNull();
      expect(row.publishedAt).toBeNull();
    });

    test('a version created without an admin user has null createdBy and updatedBy', async () => {
      const draft = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        UID_PLAIN,
        'create',
        { data: { title: 'no author' } }
      );
      await documents(ctx.server, UID_PLAIN, 'publish', { documentId: draft.documentId });

      const { meta } = await findOne(UID_PLAIN, draft.documentId, {});

      expect(meta.availableStatus).toHaveLength(1);
      const [row] = meta.availableStatus;

      expect(row.createdBy).toBeNull();
      expect(row.updatedBy).toBeNull();
    });
  });
});
