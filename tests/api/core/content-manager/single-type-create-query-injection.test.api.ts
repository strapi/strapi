import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const tagUid = 'api::sti-tag.sti-tag';
const tagModel = {
  kind: 'collectionType',
  singularName: 'sti-tag',
  pluralName: 'sti-tags',
  displayName: 'STI tag',
  draftAndPublish: false,
  attributes: { name: { type: 'string' } },
};

const homepageUid = 'api::sti-homepage.sti-homepage';
const homepageModel = {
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

const localizedUid = 'api::sti-localized.sti-localized';
const localizedModel = {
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

const publishableUid = 'api::sti-publishable.sti-publishable';
const publishableModel = {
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

/**
 * On the first create of a single type, the query string must not be able to replace the
 * RBAC-sanitized body (`?data[...]`), and the update path and locale handling must keep working.
 */
describe('Single type first create - query string cannot override the sanitized body', () => {
  const builder = createTestBuilder();
  let strapi;
  let utils;
  let adminRq;
  let restrictedRq;
  let restrictedRole;
  let restrictedUser;
  let adminUser;
  let tag;

  const url = (uid) => `/content-manager/single-types/${uid}`;

  const resetSingleTypes = async () => {
    await strapi.db.query(homepageUid).deleteMany({});
    await strapi.db.query(localizedUid).deleteMany({});
    await strapi.db.query(publishableUid).deleteMany({});
  };

  const readStored = (uid, populate: string[] = []) => strapi.db.query(uid).findOne({ populate });

  beforeAll(async () => {
    await builder
      .addContentTypes([tagModel, homepageModel, localizedModel, publishableModel])
      .addFixtures('plugin::i18n.locale', [{ name: 'French', code: 'fr' }])
      .build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

    adminUser = await strapi.db.query('admin::user').findOne({ where: { isActive: true } });

    tag = (
      await adminRq({
        method: 'POST',
        url: `/content-manager/collection-types/${tagUid}`,
        body: { name: 'tag' },
      })
    ).body.data;

    restrictedRole = await utils.createRole({
      name: 'role-single-type-create-injection',
      description: 'Can only use the headline field of single types',
    });

    const headlineOnly = { fields: ['headline'] };
    const actions = ['create', 'read', 'update'];
    await utils.assignPermissionsToRole(restrictedRole.id, [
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
    ]);

    restrictedUser = await utils.createUser({
      firstname: 'restricted',
      lastname: 'User',
      email: 'single-type-create-injection@strapi.io',
      roles: [restrictedRole.id],
    });
    restrictedRq = await createAuthRequest({ strapi, userInfo: restrictedUser });
  });

  beforeEach(resetSingleTypes);

  afterAll(async () => {
    await resetSingleTypes();
    await utils.deleteUsersById([restrictedUser.id]);
    await utils.deleteRolesById([restrictedRole.id]);

    await strapi.destroy();
    await builder.cleanup();
  });

  describe('injection attempts on the first create', () => {
    test('?data[...] does not replace the body nor add fields the role cannot write', async () => {
      const res = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        qs: { data: { internalNote: 'INJ', headline: 'QH' } },
        body: { headline: 'BH' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.headline).toBe('BH');

      const stored = await readStored(homepageUid);
      expect(stored.headline).toBe('BH');
      expect(stored.internalNote ?? null).toBeNull();
    });

    test('?data[createdBy] does not set the creator to another admin', async () => {
      expect(adminUser.id).not.toBe(restrictedUser.id);

      const res = await restrictedRq({
        method: 'PUT',
        url: url(homepageUid),
        qs: { data: { createdBy: adminUser.id } },
        body: { headline: 'BH' },
      });

      expect(res.statusCode).toBe(200);

      const stored = await readStored(homepageUid, ['createdBy', 'updatedBy']);
      expect(stored.createdBy?.id).toBe(restrictedUser.id);
      expect(stored.updatedBy?.id).toBe(restrictedUser.id);
      expect(stored.headline).toBe('BH');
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
        qs: { data: { internalNote: 'INJ', headline: 'QH' } },
        body: { headline: 'BH' },
      });

      expect(res.statusCode).toBe(200);

      const rows = await strapi.db.query(publishableUid).findMany({});
      const draft = rows.find((row) => row.publishedAt === null);
      const published = rows.find((row) => row.publishedAt !== null);

      expect(rows).toHaveLength(2);
      for (const row of [draft, published]) {
        expect(row.headline).toBe('BH');
        expect(row.internalNote ?? null).toBeNull();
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
      expect(stored.headline).toBe('BH');
      expect(stored.internalNote ?? null).toBeNull();
      expect(stored.createdBy?.id).toBe(restrictedUser.id);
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
        qs: { data: { internalNote: 'INJ', headline: 'QH', createdBy: adminUser.id } },
        body: { headline: 'BH2' },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.body.data.headline).toBe('BH2');

      const stored = await readStored(homepageUid, ['createdBy']);
      expect(stored.headline).toBe('BH2');
      expect(stored.internalNote ?? null).toBeNull();
      expect(stored.createdBy?.id).toBe(restrictedUser.id);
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

      const rows = await strapi.db.query(localizedUid).findMany({});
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
        qs: { data: { internalNote: 'INJ' } },
        body: { headline: 'BH', locale: 'fr' },
      });

      expect(res.statusCode).toBe(200);

      const stored = await readStored(localizedUid);
      expect(stored.headline).toBe('BH');
      expect(stored.internalNote ?? null).toBeNull();
    });
  });
});
