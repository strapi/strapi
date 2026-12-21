import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const articleUid: UID.ContentType = 'api::fields-query-article.fields-query-article';
const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'fields-query-article',
  pluralName: 'fields-query-articles',
  displayName: 'Fields query article',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    secret: { type: 'string' },
  },
};

const shelfUid: UID.ContentType = 'api::fields-query-shelf.fields-query-shelf';
const shelfModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'fields-query-shelf',
  pluralName: 'fields-query-shelves',
  displayName: 'Fields query shelf',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
    articles: { type: 'relation', relation: 'oneToMany', target: articleUid },
  },
};

const homepageUid: UID.ContentType = 'api::fields-query-homepage.fields-query-homepage';
const homepageModel: ContentTypeDefinition = {
  kind: 'singleType',
  singularName: 'fields-query-homepage',
  pluralName: 'fields-query-homepages',
  displayName: 'Fields query homepage',
  draftAndPublish: false,
  attributes: {
    headline: { type: 'string' },
    subtitle: { type: 'string' },
  },
};

const findPageSpy = 'permissions-fields-query-find-page';

type FindPageCall = [{ fields?: string[] }, UID.ContentType];

/**
 * The `fields` query parameter of a content manager request is sanitized with the rules of the
 * request's action. A field the role can't use for that action is dropped from `fields`, and
 * the request still succeeds with the remaining fields.
 */
describe('Admin Permissions - fields query parameter', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let restrictedRq: Rq;

  const restrictedRole = {
    name: 'role-fields-query',
    code: 'role-fields-query',
    description: 'Restricted fields per action',
    permissions: [
      {
        action: 'plugin::content-manager.explorer.read',
        subject: articleUid,
        properties: { fields: ['title'] },
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: shelfUid,
        properties: { fields: ['name', 'articles'] },
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: homepageUid,
        properties: { fields: ['headline', 'subtitle'] },
      },
      {
        action: 'plugin::content-manager.explorer.create',
        subject: homepageUid,
        properties: { fields: ['headline', 'subtitle'] },
      },
      {
        action: 'plugin::content-manager.explorer.update',
        subject: homepageUid,
        properties: { fields: ['headline'] },
      },
    ],
  };
  const restrictedUser = {
    firstname: 'restricted',
    lastname: 'User',
    email: 'fields-query.restricted@strapi.io',
    password: 'Restricted123',
    roles: [restrictedRole.code],
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-fields-query',
      scaffold(app) {
        [articleModel, shelfModel, homepageModel].forEach((model) =>
          scaffoldContentType(app, model)
        );
        scaffoldServerScript(app, path.join(__dirname, `server/${findPageSpy}.js`));
      },
      seed: { adminRoles: [restrictedRole], adminUsers: [SUPER_ADMIN, restrictedUser] },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const created = await adminRq({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}`,
      body: { title: 'Title', secret: 'Secret' },
    });
    expect(created.statusCode).toBe(201);

    restrictedRq = asRq(await createAdminClient(ctx.server, restrictedUser));
  });

  afterAll(stopAllServers);

  test('a list read drops a field the role cannot read from fields', async () => {
    // The response is also sanitized, so check the fields the sanitized query selects
    await runInServer(ctx.server, findPageSpy, 'spy');

    try {
      const res = await restrictedRq({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
        qs: { fields: ['title', 'secret'] },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0].title).toBe('Title');
      expect(res.body.results[0].secret).toBeUndefined();

      const findPageCalls = await runInServer<FindPageCall[]>(ctx.server, findPageSpy, 'calls');
      expect(findPageCalls).toHaveLength(1);
      expect(findPageCalls[0][0].fields).toEqual(['title']);
    } finally {
      await runInServer(ctx.server, findPageSpy, 'restore');
    }
  });

  test('a relation search returns a field the role can read when fields names it', async () => {
    const res = await restrictedRq({
      method: 'GET',
      url: `/content-manager/relations/${shelfUid}/articles?fields[0]=title`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].title).toBe('Title');
  });

  test('a relation search drops empty fields entries and a field the role cannot read', async () => {
    const res = await restrictedRq({
      method: 'GET',
      url: `/content-manager/relations/${shelfUid}/articles?fields[0]&fields[1]=secret`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].secret).toBeUndefined();
  });

  test('a single type write drops a field the role can read but not update from fields', async () => {
    const res = await restrictedRq({
      method: 'PUT',
      url: `/content-manager/single-types/${homepageUid}`,
      qs: { fields: ['headline', 'subtitle'] },
      body: { headline: 'Headline', subtitle: 'Subtitle' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.headline).toBe('Headline');

    const stored = await documents<{ headline: string; subtitle: string }>(
      ctx.server,
      homepageUid,
      'findFirst'
    );

    expect(stored.headline).toBe('Headline');
    // The first save creates the document, and the role can create subtitle: dropping it from
    // fields must not drop the value it was sent with
    expect(stored.subtitle).toBe('Subtitle');
  });
});
