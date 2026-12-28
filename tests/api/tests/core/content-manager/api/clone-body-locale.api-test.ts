import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * The admin clone route passes the sanitized request body to the document manager's `clone`,
 * which reads `body.locale` as the locale of the clone. These tests record that body. The route
 * validates `locale` as a string or null and sets the body locale to the request locale
 * (`getDocumentLocaleAndStatus`). For a localized type, `locale` is a string: the one sent, or the
 * default locale. For a non-localized type, it is the string sent, or `undefined` when the request
 * sent none or null.
 *
 * The spy on the document manager's `clone` runs in the server (server/clone-body-locale.js).
 */
const LOCALIZED_UID: UID.ContentType = 'api::clone-localized.clone-localized';
const PLAIN_UID: UID.ContentType = 'api::clone-plain.clone-plain';

const localizedModel: ContentTypeDefinition = {
  attributes: { title: { type: 'string', pluginOptions: { i18n: { localized: true } } } },
  pluginOptions: { i18n: { localized: true } },
  draftAndPublish: true,
  displayName: 'Clone localized',
  singularName: 'clone-localized',
  pluralName: 'clone-localizeds',
  description: '',
};

const plainModel: ContentTypeDefinition = {
  attributes: { title: { type: 'string' } },
  draftAndPublish: true,
  displayName: 'Clone plain',
  singularName: 'clone-plain',
  pluralName: 'clone-plains',
  description: '',
};

interface CloneCall {
  body: { locale?: unknown };
}

describe('CM API - clone passes the body locale to the document manager', () => {
  let ctx: TestApp;
  let rq: Rq;

  const cloneCalls = () => runInServer<CloneCall[]>(ctx.server, 'clone-body-locale', 'calls');

  const createSource = (uid: UID.ContentType, params: Record<string, unknown>) =>
    documents<{ documentId: Data.DocumentID }>(ctx.server, uid, 'create', params);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-clone-body-locale',
      scaffold(app) {
        scaffoldContentType(app, localizedModel);
        scaffoldContentType(app, plainModel);
        scaffoldServerScript(app, path.join(__dirname, 'server/clone-body-locale.js'));
      },
      seed: {
        locales: [{ code: 'fr', name: 'French (fr)' }],
        adminUsers: [SUPER_ADMIN],
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterEach(async () => {
    await runInServer(ctx.server, 'clone-body-locale', 'clear');
  });

  afterAll(stopAllServers);

  test('localized type: body.locale is the locale string the request sent', async () => {
    const source = await createSource(LOCALIZED_UID, {
      data: { title: 'Source fr' },
      locale: 'fr',
    });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${LOCALIZED_UID}/clone/${source.documentId}`,
      body: { title: 'Clone fr', locale: 'fr' },
    });

    expect(res.statusCode).toBe(200);
    const calls = await cloneCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].body.locale).toBe('fr');
    expect(res.body.data.locale).toBe('fr');
  });

  test('localized type without a body locale: body.locale is the default locale', async () => {
    const source = await createSource(LOCALIZED_UID, { data: { title: 'Source en' } });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${LOCALIZED_UID}/clone/${source.documentId}`,
      body: { title: 'Clone default' },
    });

    expect(res.statusCode).toBe(200);
    const [{ body }] = await cloneCalls();
    expect(body.locale).toBe('en');
  });

  test('localized type: a non-string body locale is rejected before clone runs', async () => {
    const source = await createSource(LOCALIZED_UID, { data: { title: 'Source en' } });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${LOCALIZED_UID}/clone/${source.documentId}`,
      body: { title: 'Clone invalid', locale: 42 },
    });

    expect(res.statusCode).toBe(400);
    expect(await cloneCalls()).toHaveLength(0);
  });

  test('localized type: a null body locale becomes the default locale', async () => {
    const source = await createSource(LOCALIZED_UID, { data: { title: 'Source en' } });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${LOCALIZED_UID}/clone/${source.documentId}`,
      body: { title: 'Clone null', locale: null },
    });

    expect(res.statusCode).toBe(200);
    const [{ body }] = await cloneCalls();
    expect(body.locale).toBe('en');
  });

  test('non-localized type without a body locale: body.locale is undefined', async () => {
    const source = await createSource(PLAIN_UID, { data: { title: 'Source plain' } });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${PLAIN_UID}/clone/${source.documentId}`,
      body: { title: 'Clone plain' },
    });

    expect(res.statusCode).toBe(200);
    const [{ body }] = await cloneCalls();
    expect(body.locale).toBeUndefined();
  });

  test('non-localized type: a body locale string reaches clone as sent', async () => {
    const source = await createSource(PLAIN_UID, { data: { title: 'Source plain' } });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${PLAIN_UID}/clone/${source.documentId}`,
      body: { title: 'Clone plain locale', locale: 'fr' },
    });

    expect(res.statusCode).toBe(200);
    const [{ body }] = await cloneCalls();
    expect(body.locale).toBe('fr');
  });

  test('non-localized type: a null body locale reaches clone as undefined', async () => {
    const source = await createSource(PLAIN_UID, { data: { title: 'Source plain' } });

    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${PLAIN_UID}/clone/${source.documentId}`,
      body: { title: 'Clone plain null', locale: null },
    });

    expect(res.statusCode).toBe(200);
    const [{ body }] = await cloneCalls();
    expect(body.locale).toBeUndefined();
  });
});
