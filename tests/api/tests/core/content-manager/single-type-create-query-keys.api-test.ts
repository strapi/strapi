import type { UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const tagUid: UID.ContentType = 'api::sti-tag.sti-tag';
const tagModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'sti-tag',
  pluralName: 'sti-tags',
  displayName: 'STI tag',
  draftAndPublish: false,
  attributes: { name: { type: 'string' } },
};

const homepageUid: UID.ContentType = 'api::sti-homepage.sti-homepage';
const homepageModel: ContentTypeDefinition = {
  kind: 'singleType',
  singularName: 'sti-homepage',
  pluralName: 'sti-homepages',
  displayName: 'STI homepage',
  draftAndPublish: false,
  attributes: {
    headline: { type: 'string' },
    internalNote: { type: 'string' },
    related: { type: 'relation', relation: 'manyToMany', target: tagUid },
  },
};

const localizedUid: UID.ContentType = 'api::sti-localized.sti-localized';
const localizedModel: ContentTypeDefinition = {
  kind: 'singleType',
  singularName: 'sti-localized',
  pluralName: 'sti-localizeds',
  displayName: 'STI localized',
  draftAndPublish: false,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    headline: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    internalNote: { type: 'string', pluginOptions: { i18n: { localized: true } } },
  },
};

const publishableUid: UID.ContentType = 'api::sti-publishable.sti-publishable';
const publishableModel: ContentTypeDefinition = {
  kind: 'singleType',
  singularName: 'sti-publishable',
  pluralName: 'sti-publishables',
  displayName: 'STI publishable',
  draftAndPublish: true,
  attributes: {
    headline: { type: 'string' },
    internalNote: { type: 'string' },
  },
};

const headlineOnly = { fields: ['headline'] };
const actions = ['create', 'read', 'update'];

// Can only use the headline field of single types
const restrictedRole = {
  name: 'role-single-type-create-query',
  code: 'role-single-type-create-query',
  description: 'Can only use the headline field of single types',
  permissions: [
    ...actions.map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: homepageUid,
      properties: headlineOnly,
    })),
    ...actions.map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: localizedUid,
      properties: { ...headlineOnly, locales: ['en', 'fr'] },
    })),
    ...[...actions, 'publish'].map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: publishableUid,
      properties: headlineOnly,
    })),
    {
      action: 'plugin::content-manager.explorer.read',
      subject: tagUid,
      properties: { fields: ['name'] },
    },
  ],
};

const restrictedUserInfo = {
  firstname: 'restricted',
  lastname: 'User',
  email: 'single-type-create-query@strapi.io',
  password: 'Restricted123',
  roles: [restrictedRole.code],
};

type Stored = Record<string, any> | null;

/**
 * On the first create of a single type, the query string must not be able to replace the
 * RBAC-sanitized body (`?data[...]`), and the update path and locale handling must keep working.
 */
describe('Single type first create - query string cannot override the sanitized body', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let restrictedRq: Rq;
  let restrictedUserId: number;
  let adminUserId: number;
  let tag: { id: number; documentId: string };

  const url = (uid: UID.ContentType) => `/content-manager/single-types/${uid}`;

  const resetSingleTypes = async () => {
    await queryDb(ctx.server, homepageUid, 'deleteMany', {});
    await queryDb(ctx.server, localizedUid, 'deleteMany', {});
    await queryDb(ctx.server, publishableUid, 'deleteMany', {});
  };

  const readStored = (uid: UID.ContentType, populate: string[] = []) =>
    queryDb<Stored>(ctx.server, uid, 'findOne', { populate });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-single-type-create-query-keys',
      scaffold(app) {
        [tagModel, homepageModel, localizedModel, publishableModel].forEach((model) =>
          scaffoldContentType(app, model)
        );
      },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
        adminRoles: [restrictedRole],
        adminUsers: [SUPER_ADMIN, restrictedUserInfo],
      },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    restrictedRq = asRq(await createAdminClient(ctx.server, restrictedUserInfo));

    adminUserId = ctx.seeded.adminUsers.find(({ email }) => email === SUPER_ADMIN.email)!.id;
    restrictedUserId = ctx.seeded.adminUsers.find(
      ({ email }) => email === restrictedUserInfo.email
    )!.id;

    tag = (
      await adminRq({
        method: 'POST',
        url: `/content-manager/collection-types/${tagUid}`,
        body: { name: 'tag' },
      })
    ).body.data;
  });

  beforeEach(resetSingleTypes);

  afterAll(stopAllServers);

  describe('query keys on the first create', () => {
    test('?data[...] does not replace the body nor add fields the role cannot write', async () => {
      const res = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        qs: { data: { internalNote: 'QN', headline: 'QH' } },
        body: { headline: 'BH' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.headline).toBe('BH');

      const stored = await readStored(homepageUid);
      expect(stored!.headline).toBe('BH');
      expect(stored!.internalNote ?? null).toBeNull();
    });

    test('?data[createdBy] does not set the creator to another admin', async () => {
      expect(adminUserId).not.toBe(restrictedUserId);

      const res = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        qs: { data: { createdBy: adminUserId } },
        body: { headline: 'BH' },
      });

      expect(res.statusCode).toBe(200);

      const stored = await readStored(homepageUid, ['createdBy', 'updatedBy']);
      expect(stored!.createdBy?.id).toBe(restrictedUserId);
      expect(stored!.updatedBy?.id).toBe(restrictedUserId);
      expect(stored!.headline).toBe('BH');
    });

    test('?data[related] does not set a relation the role cannot write', async () => {
      const shapes = [
        { related: [tag.documentId] },
        { related: { connect: [{ documentId: tag.documentId }] } },
        { related: { set: [{ documentId: tag.documentId }] } },
        { related: [tag.id] },
      ];

      for (const data of shapes) {
        await resetSingleTypes();

        await restrictedRq({
          method: 'PUT',
          url: url(homepageUid),
          qs: { data },
          body: { headline: 'BH' },
        });

        const stored = await readStored(homepageUid, ['related']);
        expect(stored?.related ?? []).toHaveLength(0);
        expect(stored?.headline).toBe('BH');
      }
    });
  });

  describe('publish path', () => {
    test('?data[...] does not replace the body nor add fields the role cannot write', async () => {
      const res = await restrictedRq({
        method: 'POST',
        url: `${url(publishableUid)}/actions/publish`,
        qs: { data: { internalNote: 'QN', headline: 'QH' } },
        body: { headline: 'BH' },
      });

      expect(res.statusCode).toBe(200);

      const rows = await queryDb<Array<Record<string, any>>>(
        ctx.server,
        publishableUid,
        'findMany',
        {}
      );
      const draft = rows.find((row) => row.publishedAt === null);
      const published = rows.find((row) => row.publishedAt !== null);

      expect(rows).toHaveLength(2);
      for (const row of [draft, published]) {
        expect(row!.headline).toBe('BH');
        expect(row!.internalNote ?? null).toBeNull();
      }
    });
  });

  describe('controls', () => {
    test('a normal first create stores the body', async () => {
      const res = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        body: { headline: 'BH', internalNote: 'not allowed' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.headline).toBe('BH');

      const stored = await readStored(homepageUid, ['createdBy']);
      expect(stored!.headline).toBe('BH');
      expect(stored!.internalNote ?? null).toBeNull();
      expect(stored!.createdBy?.id).toBe(restrictedUserId);
    });

    test('an update after the create works and ignores ?data[...]', async () => {
      const created = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        body: { headline: 'BH' },
      });
      expect(created.statusCode).toBe(200);

      const updated = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        qs: { data: { internalNote: 'QN', headline: 'QH', createdBy: adminUserId } },
        body: { headline: 'BH2' },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.body.data.headline).toBe('BH2');

      const stored = await readStored(homepageUid, ['createdBy']);
      expect(stored!.headline).toBe('BH2');
      expect(stored!.internalNote ?? null).toBeNull();
      expect(stored!.createdBy?.id).toBe(restrictedUserId);
    });

    test('a localized single type is created and updated in the requested locale', async () => {
      const created = await restrictedRq({
        method: 'PUT',
        url: url(localizedUid),
        qs: { locale: 'fr' },
        body: { headline: 'Bonjour', locale: 'fr' },
      });

      expect(created.statusCode).toBe(200);
      expect(created.body.data.locale).toBe('fr');

      const updated = await restrictedRq({
        method: 'PUT',
        url: url(localizedUid),
        qs: { locale: 'fr' },
        body: { headline: 'Salut', locale: 'fr' },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.body.data.locale).toBe('fr');

      const rows = await queryDb<Array<Record<string, any>>>(
        ctx.server,
        localizedUid,
        'findMany',
        {}
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].locale).toBe('fr');
      expect(rows[0].headline).toBe('Salut');
    });

    // Control, not a reproduction: for localized types the i18n middleware resets
    // `ctx.request.query` before the controller runs, so this case also passes without the fix.
    test('control: a localized single type first create keeps the body when the query also carries data', async () => {
      const res = await restrictedRq({
        method: 'PUT',
        url: url(localizedUid),
        qs: { data: { internalNote: 'QN' } },
        body: { headline: 'BH', locale: 'fr' },
      });

      expect(res.statusCode).toBe(200);

      const stored = await readStored(localizedUid);
      expect(stored!.headline).toBe('BH');
      expect(stored!.internalNote ?? null).toBeNull();
    });
  });
});
