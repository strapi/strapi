import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * The admin clone route validates the body `locale` as a string, null, or absent. For a
 * non-localized content type, it does not fill it, so a request with `locale: null` used to reach
 * the document service `clone` as `locale: null`, a value its params do not allow.
 *
 * These tests check that a null body locale clones the same document as an absent one, through the
 * route and through the document service, and that the route passes no null locale to `clone`.
 *
 * The document middleware that records the `clone` calls, and the document service `clone`, run in
 * the server (server/clone-locale.js).
 */
const PLAIN_UID: UID.ContentType = 'api::clone-locale-plain.clone-locale-plain';
const TARGET_UID: UID.ContentType = 'api::clone-locale-target.clone-locale-target';
const LOCALIZED_UID: UID.ContentType = 'api::clone-locale-localized.clone-locale-localized';

const targetModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Clone locale target',
  singularName: 'clone-locale-target',
  pluralName: 'clone-locale-targets',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const localizedModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Clone locale localized',
  singularName: 'clone-locale-localized',
  pluralName: 'clone-locale-localizeds',
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
  },
};

const plainModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Clone locale plain',
  singularName: 'clone-locale-plain',
  pluralName: 'clone-locale-plains',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    target: { type: 'relation', relation: 'manyToOne', target: TARGET_UID },
    localizedTarget: { type: 'relation', relation: 'manyToOne', target: LOCALIZED_UID },
  },
};

// The request body locales: `undefined` means the body has no `locale` key
type BodyLocale = string | null | undefined;

// The rows the snapshots read
interface PlainRow {
  title: string;
  locale: string | null;
  publishedAt: string | null;
  target: { documentId: Data.DocumentID } | null;
  localizedTarget: { documentId: Data.DocumentID; locale: string } | null;
}

interface LocalizedRow {
  title: string;
  locale: string;
  publishedAt: string | null;
}

describe('CM API - clone with a null body locale', () => {
  let ctx: TestApp;
  let rq: Rq;

  // The `locale` param of each document service `clone` call, recorded in the server
  const recordedCloneLocales = async () =>
    (
      await runInServer<Array<{ locale?: unknown }>>(ctx.server, 'clone-locale', 'cloneLocales')
    ).map(({ locale }) => locale);

  // `strapi.documents(uid).clone(params)` in the server, with the `undefined` params kept
  const cloneInServer = (uid: UID.ContentType, params: Record<string, unknown>) =>
    runInServer<{ documentId: Data.DocumentID; entries: unknown[] }>(
      ctx.server,
      'clone-locale',
      'clone',
      {
        uid,
        params,
        undefinedKeys: Object.keys(params).filter((key) => params[key] === undefined),
      }
    );

  const plainSnapshot = async (documentId: Data.DocumentID) => {
    const rows = await queryDb<PlainRow[]>(ctx.server, PLAIN_UID, 'findMany', {
      where: { documentId },
      populate: ['target', 'localizedTarget'],
      orderBy: { publishedAt: 'desc' },
    });

    return rows.map((row) => ({
      title: row.title,
      locale: row.locale,
      published: row.publishedAt !== null,
      target: row.target?.documentId ?? null,
      localizedTarget:
        row.localizedTarget === null
          ? null
          : { documentId: row.localizedTarget.documentId, locale: row.localizedTarget.locale },
    }));
  };

  const localizedSnapshot = async (documentId: Data.DocumentID) => {
    const rows = await queryDb<LocalizedRow[]>(ctx.server, LOCALIZED_UID, 'findMany', {
      where: { documentId },
      orderBy: [{ locale: 'asc' }, { publishedAt: 'desc' }],
    });

    return rows.map((row) => ({
      title: row.title,
      locale: row.locale,
      published: row.publishedAt !== null,
    }));
  };

  // The response document, without the fields that differ on every clone
  const CLONE_FIELDS = new Set(['id', 'documentId', 'createdAt', 'updatedAt']);
  const responseData = (data: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(data).filter(([key]) => !CLONE_FIELDS.has(key)));

  const cloneThroughRoute = async (
    uid: UID.ContentType,
    sourceId: Data.DocumentID,
    locale: BodyLocale
  ) => {
    const body: Record<string, unknown> = { title: 'Clone' };
    if (locale !== undefined) {
      body.locale = locale;
    }

    await runInServer(ctx.server, 'clone-locale', 'resetCloneLocales');
    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${uid}/clone/${sourceId}`,
      body,
    });

    return { res, cloneLocales: await recordedCloneLocales() };
  };

  let plainSourceId: Data.DocumentID;
  let localizedSourceId: Data.DocumentID;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-clone-locale',
      scaffold(app) {
        for (const model of [targetModel, localizedModel, plainModel]) {
          scaffoldContentType(app, model);
        }
        scaffoldServerScript(app, path.join(__dirname, 'server/clone-locale.js'));
      },
      seed: {
        locales: [{ code: 'fr', name: 'French (fr)' }],
        adminUsers: [SUPER_ADMIN],
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    await runInServer(ctx.server, 'clone-locale', 'setup');

    const target = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      TARGET_UID,
      'create',
      { data: { name: 'Target' } }
    );

    const localizedSource = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      LOCALIZED_UID,
      'create',
      { data: { title: 'Source en' }, locale: 'en' }
    );
    await documents(ctx.server, LOCALIZED_UID, 'update', {
      documentId: localizedSource.documentId,
      data: { title: 'Source fr' },
      locale: 'fr',
    });
    await documents(ctx.server, LOCALIZED_UID, 'publish', {
      documentId: localizedSource.documentId,
      locale: '*',
    });
    localizedSourceId = localizedSource.documentId;

    const plainSource = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      PLAIN_UID,
      'create',
      {
        data: {
          title: 'Source',
          target: target.documentId,
          localizedTarget: { documentId: localizedSource.documentId, locale: 'fr' },
        },
      }
    );
    await documents(ctx.server, PLAIN_UID, 'publish', { documentId: plainSource.documentId });
    plainSourceId = plainSource.documentId;
  });

  afterAll(stopAllServers);

  describe('non-localized content type', () => {
    test('a null body locale clones the same document as an absent one', async () => {
      const results = [];
      for (const locale of [undefined, null]) {
        const { res, cloneLocales: locales } = await cloneThroughRoute(
          PLAIN_UID,
          plainSourceId,
          locale
        );
        results.push({
          status: res.statusCode,
          data: responseData(res.body.data),
          rows: await plainSnapshot(res.body.data.documentId),
          cloneLocales: locales,
        });
      }

      const [absent, nullLocale] = results;

      expect(absent.status).toBe(200);
      expect(nullLocale.status).toBe(200);
      expect(nullLocale.data).toEqual(absent.data);
      expect(nullLocale.rows).toEqual(absent.rows);
      // DP: only the draft is cloned, with the source relations
      expect(absent.rows).toHaveLength(1);
      expect(absent.rows[0]).toMatchObject({
        title: 'Clone',
        published: false,
        target: expect.any(String),
        localizedTarget: { documentId: localizedSourceId, locale: 'fr' },
      });
    });

    test('a null body locale reaches the document service clone as undefined', async () => {
      const { res, cloneLocales: locales } = await cloneThroughRoute(
        PLAIN_UID,
        plainSourceId,
        null
      );

      expect(res.statusCode).toBe(200);
      expect(locales).toEqual([undefined]);
    });
  });

  describe('localized content type', () => {
    test('a null body locale clones the default locale, like an absent one', async () => {
      const results = [];
      for (const locale of [undefined, null, 'fr']) {
        const { res, cloneLocales: locales } = await cloneThroughRoute(
          LOCALIZED_UID,
          localizedSourceId,
          locale
        );
        results.push({
          status: res.statusCode,
          data: responseData(res.body.data),
          rows: await localizedSnapshot(res.body.data.documentId),
          cloneLocales: locales,
        });
      }

      const [absent, nullLocale, fr] = results;

      expect(absent.status).toBe(200);
      expect(nullLocale.status).toBe(200);
      expect(nullLocale.data).toEqual(absent.data);
      expect(nullLocale.rows).toEqual(absent.rows);
      expect(absent.rows).toEqual([{ title: 'Clone', locale: 'en', published: false }]);
      expect(nullLocale.cloneLocales).toEqual(['en']);
      expect(fr.status).toBe(200);
      expect(fr.rows).toEqual([{ title: 'Clone', locale: 'fr', published: false }]);
    });
  });

  describe('document service', () => {
    test('clone of a non-localized document is the same with a null or undefined locale', async () => {
      const variants = {
        omitted: { data: { title: 'Clone' } },
        undefined: { data: { title: 'Clone' }, locale: undefined },
        null: { data: { title: 'Clone' }, locale: null },
        nullInData: { data: { title: 'Clone', locale: null }, locale: null },
      };

      const results: Record<string, unknown> = {};
      for (const [name, params] of Object.entries(variants)) {
        const result = await cloneInServer(PLAIN_UID, {
          ...params,
          documentId: plainSourceId,
        });
        results[name] = {
          entries: result.entries.length,
          rows: await plainSnapshot(result.documentId),
        };
      }

      expect(results.undefined).toEqual(results.omitted);
      expect(results.null).toEqual(results.omitted);
      expect(results.nullInData).toEqual(results.omitted);
    });
  });
});
