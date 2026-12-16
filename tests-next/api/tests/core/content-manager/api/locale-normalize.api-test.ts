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
import { asRq, type Rq, type RqOptions, type RqResponse } from '../utils/rq';

/**
 * The content manager routes read the request locale with `getDocumentLocaleAndStatus`, which
 * accepts a string, `null`, an empty string, or no locale. A `null` or empty locale means "no
 * locale", so the routes pass it to the document service as `undefined`, like an absent one.
 *
 * For a localized type, i18n replaces a missing body locale with the default locale before the
 * route runs, so only the query locale of `findOne` can still be empty there.
 *
 * The document middleware that records the document service calls runs in the server
 * (server/locale-normalize.js).
 */
const PLAIN_UID: UID.ContentType = 'api::locale-norm-plain.locale-norm-plain';
const LOCALIZED_UID: UID.ContentType = 'api::locale-norm-localized.locale-norm-localized';
const UNIQUE_UID: UID.ContentType = 'api::locale-norm-unique.locale-norm-unique';

const plainModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Locale norm plain',
  singularName: 'locale-norm-plain',
  pluralName: 'locale-norm-plains',
  draftAndPublish: true,
  attributes: { title: { type: 'string' } },
};

const localizedModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Locale norm localized',
  singularName: 'locale-norm-localized',
  pluralName: 'locale-norm-localizeds',
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
  },
};

// Without draft and publish, every entry is published, so the unique check always runs
const uniqueModel: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Locale norm unique',
  singularName: 'locale-norm-unique',
  pluralName: 'locale-norm-uniques',
  draftAndPublish: false,
  attributes: { code: { type: 'string', unique: true } },
};

// The request locale: `undefined` means the request has no `locale`
type RequestLocale = string | null | undefined;
// A row: its `locale` column and whether it is the published version
type Row = [locale: string | null, status: 'draft' | 'published'];
// A document service call that has a `locale` param, and that param
type Call = [action: string, locale: unknown];

const variants: Array<[name: string, locale: RequestLocale]> = [
  ['absent', undefined],
  ['null', null],
  ['empty', ''],
  ['fr', 'fr'],
];

describe('CM API - request locale passed to the document service', () => {
  let ctx: TestApp;
  let rq: Rq;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-locale-normalize',
      scaffold(app) {
        for (const model of [plainModel, localizedModel, uniqueModel]) {
          scaffoldContentType(app, model);
        }
        scaffoldServerScript(app, path.join(__dirname, 'server/locale-normalize.js'));
      },
      seed: {
        locales: [{ code: 'fr', name: 'French (fr)' }],
        adminUsers: [SUPER_ADMIN],
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    await runInServer(ctx.server, 'locale-normalize', 'setup', {
      uids: [PLAIN_UID, LOCALIZED_UID],
    });
  });

  afterAll(stopAllServers);

  const rows = async (uid: UID.ContentType, documentId: Data.DocumentID): Promise<Row[]> => {
    const entries = await queryDb<Array<{ locale: string | null; publishedAt: string | null }>>(
      ctx.server,
      uid,
      'findMany',
      {
        where: { documentId },
      }
    );

    // Postgres sorts NULL publishedAt first on DESC. SQLite and MySQL sort it last.
    // Compare the stored rows in a fixed order instead of depending on that.
    return entries
      .map((entry): Row => [entry.locale, entry.publishedAt === null ? 'draft' : 'published'])
      .sort((left, right) => {
        if (left[0] !== right[0]) {
          if (left[0] === null) return -1;
          if (right[0] === null) return 1;
          return left[0] < right[0] ? -1 : 1;
        }

        if (left[1] === right[1]) return 0;
        return left[1] === 'published' ? -1 : 1;
      });
  };

  const withLocale = (body: Record<string, unknown>, locale: RequestLocale) =>
    locale === undefined ? body : { ...body, locale };

  // Sends a request and returns it with the distinct document service calls it made. Other
  // middlewares (e.g. EE review workflows) can repeat a lookup with the same locale.
  const send = async (request: RqOptions) => {
    await runInServer(ctx.server, 'locale-normalize', 'resetCalls');
    const res = await rq(request);
    const calls = (
      await runInServer<Array<{ action: string; locale?: unknown }>>(
        ctx.server,
        'locale-normalize',
        'calls'
      )
    ).map(({ action, locale }): Call => [action, locale]);
    const distinct = calls.filter(
      ([action, locale], index) =>
        calls.findIndex((call) => call[0] === action && call[1] === locale) === index
    );
    return { res, calls: distinct };
  };

  const createSource = async (uid: UID.ContentType) => {
    const source = await documents<{ documentId: Data.DocumentID }>(ctx.server, uid, 'create', {
      data: { title: 'Source' },
    });
    if (uid === LOCALIZED_UID) {
      await documents(ctx.server, uid, 'update', {
        documentId: source.documentId,
        locale: 'fr',
        data: { title: 'Source fr' },
      });
    }
    return source.documentId;
  };

  describe('non-localized content type', () => {
    const base = `/content-manager/collection-types/${PLAIN_UID}`;

    // The locale passed to the document service: a real locale is kept, any other is undefined
    const expectedLocale: Record<string, string | undefined> = {
      absent: undefined,
      null: undefined,
      empty: undefined,
      fr: 'fr',
    };
    // A non-localized entry has no locale: the body `locale` is never stored, and the writes
    // (create, update, clone) get no `locale` param, so `calls` does not list them
    const storedLocale = null;

    test.each(variants)('create, body locale %s', async (name, locale) => {
      const { res, calls } = await send({
        method: 'POST',
        url: base,
        body: withLocale({ title: 'Created' }, locale),
      });

      expect(res.statusCode).toBe(201);
      expect(calls).toEqual([]);
      expect(await rows(PLAIN_UID, res.body.data.documentId)).toEqual([[storedLocale, 'draft']]);
    });

    test.each(variants)('update, body locale %s', async (name, locale) => {
      const sourceId = await createSource(PLAIN_UID);
      const { res, calls } = await send({
        method: 'PUT',
        url: `${base}/${sourceId}`,
        body: withLocale({ title: 'Updated' }, locale),
      });

      expect(res.statusCode).toBe(200);
      expect(calls).toEqual([['findOne', expectedLocale[name]]]);
      expect(await rows(PLAIN_UID, sourceId)).toEqual([[storedLocale, 'draft']]);
    });

    test.each(variants)('clone, body locale %s', async (name, locale) => {
      const sourceId = await createSource(PLAIN_UID);
      const { res, calls } = await send({
        method: 'POST',
        url: `${base}/clone/${sourceId}`,
        body: withLocale({ title: 'Cloned' }, locale),
      });

      expect(res.statusCode).toBe(200);
      expect(calls).toEqual([['findOne', expectedLocale[name]]]);
      expect(await rows(PLAIN_UID, res.body.data.documentId)).toEqual([[storedLocale, 'draft']]);
    });

    // A query string cannot hold a null locale
    test.each(variants.filter(([name]) => name !== 'null'))(
      'findOne, query locale %s',
      async (name, locale) => {
        const sourceId = await createSource(PLAIN_UID);
        const query = locale === undefined ? '' : `?locale=${locale}`;
        const { res, calls } = await send({ method: 'GET', url: `${base}/${sourceId}${query}` });

        expect(res.statusCode).toBe(200);
        expect(calls).toEqual([['findOne', expectedLocale[name]]]);
        expect(res.body.data.documentId).toBe(sourceId);
        expect(res.body.data.locale).toBeNull();
      }
    );

    test.each(variants)('publish, body locale %s', async (name, locale) => {
      const sourceId = await createSource(PLAIN_UID);
      const { res, calls } = await send({
        method: 'POST',
        url: `${base}/${sourceId}/actions/publish`,
        body: withLocale({}, locale),
      });

      expect(res.statusCode).toBe(200);
      expect(calls).toEqual([
        ['findOne', expectedLocale[name]],
        ['publish', expectedLocale[name]],
      ]);
      expect(await rows(PLAIN_UID, sourceId)).toEqual([
        [storedLocale, 'published'],
        [storedLocale, 'draft'],
      ]);
    });
  });

  // The unique check of the entity validator filters on the locale param. A non-localized entry
  // stores no locale, so a body locale must not reach the document service as a param either:
  // a request with `"locale": "fr"` must still see the values stored with no locale.
  describe('non-localized content type, unique field', () => {
    const base = `/content-manager/collection-types/${UNIQUE_UID}`;

    // Stores an entry with no locale, without going through the content manager
    const seed = async (code: string): Promise<Data.DocumentID> => {
      const entry = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        UNIQUE_UID,
        'create',
        { data: { code } }
      );
      expect(await rows(UNIQUE_UID, entry.documentId)).toEqual([[null, 'published']]);
      return entry.documentId;
    };

    const count = (code: string): Promise<number> =>
      queryDb<number>(ctx.server, UNIQUE_UID, 'count', { where: { code } });

    const expectUniqueError = (res: RqResponse) => {
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'This attribute must be unique',
        details: { errors: [{ path: ['code'], message: 'This attribute must be unique' }] },
      });
    };

    test('create, body locale fr, rejects a value stored with no locale', async () => {
      await seed('create-taken');

      const res = await rq({
        method: 'POST',
        url: base,
        body: { code: 'create-taken', locale: 'fr' },
      });

      expectUniqueError(res);
      expect(await count('create-taken')).toBe(1);
    });

    test('update, body locale fr, rejects a value stored with no locale', async () => {
      await seed('update-taken');
      const otherId = await seed('update-other');

      const res = await rq({
        method: 'PUT',
        url: `${base}/${otherId}`,
        body: { code: 'update-taken', locale: 'fr' },
      });

      expectUniqueError(res);
      expect(await count('update-taken')).toBe(1);
    });

    test('clone, body locale fr, rejects a value stored with no locale', async () => {
      await seed('clone-taken');
      const sourceId = await seed('clone-source');

      const res = await rq({
        method: 'POST',
        url: `${base}/clone/${sourceId}`,
        body: { code: 'clone-taken', locale: 'fr' },
      });

      expectUniqueError(res);
      expect(await count('clone-taken')).toBe(1);
    });
  });

  describe('localized content type', () => {
    const base = `/content-manager/collection-types/${LOCALIZED_UID}`;

    // i18n sets the default locale on the body when it has no locale
    const bodyLocale: Record<string, string> = { absent: 'en', null: 'en', empty: 'en', fr: 'fr' };

    test.each(variants)('create, body locale %s', async (name, locale) => {
      const { res, calls } = await send({
        method: 'POST',
        url: base,
        body: withLocale({ title: 'Created' }, locale),
      });

      expect(res.statusCode).toBe(201);
      expect(calls).toEqual([['create', bodyLocale[name]]]);
      expect(await rows(LOCALIZED_UID, res.body.data.documentId)).toEqual([
        [bodyLocale[name], 'draft'],
      ]);
    });

    test.each(variants)('update, body locale %s', async (name, locale) => {
      const sourceId = await createSource(LOCALIZED_UID);
      const { res, calls } = await send({
        method: 'PUT',
        url: `${base}/${sourceId}`,
        body: withLocale({ title: 'Updated' }, locale),
      });

      expect(res.statusCode).toBe(200);
      expect(calls).toEqual([
        ['findOne', bodyLocale[name]],
        ['update', bodyLocale[name]],
      ]);
      expect(res.body.data).toMatchObject({ locale: bodyLocale[name], title: 'Updated' });
    });

    test.each(variants)('clone, body locale %s', async (name, locale) => {
      const sourceId = await createSource(LOCALIZED_UID);
      const { res, calls } = await send({
        method: 'POST',
        url: `${base}/clone/${sourceId}`,
        body: withLocale({ title: 'Cloned' }, locale),
      });

      expect(res.statusCode).toBe(200);
      expect(calls).toEqual([
        ['findOne', bodyLocale[name]],
        ['clone', bodyLocale[name]],
      ]);
      expect(await rows(LOCALIZED_UID, res.body.data.documentId)).toEqual([
        [bodyLocale[name], 'draft'],
      ]);
    });

    test.each(variants.filter(([name]) => name !== 'null'))(
      'findOne, query locale %s',
      async (name, locale) => {
        const sourceId = await createSource(LOCALIZED_UID);
        const query = locale === undefined ? '' : `?locale=${locale}`;
        const { res, calls } = await send({ method: 'GET', url: `${base}/${sourceId}${query}` });

        // The query locale is not filled by i18n: the document service applies the default one
        expect(res.statusCode).toBe(200);
        expect(calls).toEqual([['findOne', locale === 'fr' ? 'fr' : undefined]]);
        expect(res.body.data.locale).toBe(bodyLocale[name]);
      }
    );

    test.each(variants)('publish, body locale %s', async (name, locale) => {
      const sourceId = await createSource(LOCALIZED_UID);
      const { res, calls } = await send({
        method: 'POST',
        url: `${base}/${sourceId}/actions/publish`,
        body: withLocale({}, locale),
      });

      expect(res.statusCode).toBe(200);
      expect(calls).toEqual([
        ['findOne', bodyLocale[name]],
        ['update', bodyLocale[name]],
        ['publish', bodyLocale[name]],
      ]);
      expect(res.body.data).toMatchObject({ locale: bodyLocale[name] });
      expect(res.body.data.publishedAt).not.toBeNull();
    });
  });
});
