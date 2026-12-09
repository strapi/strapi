import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const uid = 'api::localized-page.localized-page';

/**
 * The other locales of a document, in the `localizations` of a response, are sanitized with the
 * user's read permissions, like any related entry.
 */
describe('Admin Permissions - localizations of the write responses', () => {
  const builder = createTestBuilder();
  let strapi;
  let utils;
  let rq;
  let role;
  let user;
  let documentId: string;

  beforeAll(async () => {
    await builder
      .addContentTypes([
        {
          kind: 'collectionType',
          singularName: 'localized-page',
          pluralName: 'localized-pages',
          displayName: 'Localized page',
          draftAndPublish: false,
          pluginOptions: { i18n: { localized: true } },
          attributes: {
            title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
            secret: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          },
        },
      ])
      .build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);

    const locales = strapi.plugin('i18n').service('locales');
    if (!(await locales.findByCode('fr'))) {
      await locales.create({ code: 'fr', name: 'French' });
    }

    // Can read and update the title of the en locale only
    role = await utils.createRole({ name: 'localized-en-title', description: 'en title' });
    await utils.assignPermissionsToRole(
      role.id,
      ['read', 'update'].map((action) => ({
        action: `plugin::content-manager.explorer.${action}`,
        subject: uid,
        properties: { fields: ['title'], locales: ['en'] },
      }))
    );
    user = await utils.createUser({
      firstname: 'localized',
      lastname: 'en',
      email: 'localized.en@strapi.io',
      roles: [role.id],
    });
    rq = await createAuthRequest({ strapi, userInfo: user });

    const en = await strapi
      .documents(uid)
      .create({ locale: 'en', data: { title: 'EN title', secret: 'EN-SECRET' } });
    await strapi.documents(uid).update({
      documentId: en.documentId,
      locale: 'fr',
      data: { title: 'FR title', secret: 'FR-SECRET' },
    });
    documentId = en.documentId;
  });

  afterAll(async () => {
    await utils.deleteUsersById([user.id]);
    await utils.deleteRolesById([role.id]);
    await strapi.destroy();
    await builder.cleanup();
  });

  test('the update response does not return the fields of a locale the user cannot read', async () => {
    const url = `/content-manager/collection-types/${uid}/${documentId}`;

    const readFr = await rq({ method: 'GET', url, qs: { locale: 'fr' } });
    expect(readFr.statusCode).toBe(403);

    const res = await rq({ method: 'PUT', url, qs: { locale: 'en' }, body: { title: 'EN v2' } });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.title).toBe('EN v2');
    expect(res.body.data).not.toHaveProperty('secret');

    const [fr] = res.body.data.localizations;
    expect(fr).toMatchObject({ documentId, locale: 'fr' });
    expect(fr).not.toHaveProperty('title');
    expect(fr).not.toHaveProperty('secret');
  });
});
