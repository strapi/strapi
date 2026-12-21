import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const uid: UID.ContentType = 'api::localized-page.localized-page';

const pageModel: ContentTypeDefinition = {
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
};

// Can read and update the title of the en locale only
const enTitleRole = {
  name: 'localized-en-title',
  code: 'localized-en-title',
  description: 'en title',
  permissions: ['read', 'update'].map((action) => ({
    action: `plugin::content-manager.explorer.${action}`,
    subject: uid,
    properties: { fields: ['title'], locales: ['en'] },
  })),
};

const enTitleUser = {
  firstname: 'localized',
  lastname: 'en',
  email: 'localized.en@strapi.io',
  password: 'Localized123',
  roles: [enTitleRole.code],
};

/**
 * The other locales of a document, in the `localizations` of a response, are sanitized with the
 * user's read permissions, like any related entry.
 */
describe('Admin Permissions - localizations of the write responses', () => {
  let ctx: TestApp;
  let rq: Rq;
  let documentId: string;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-localizations',
      scaffold(app) {
        scaffoldContentType(app, pageModel);
      },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
        adminRoles: [enTitleRole],
        adminUsers: [SUPER_ADMIN, enTitleUser],
        entries: [
          {
            uid,
            locale: 'en',
            ref: 'page',
            data: { title: 'EN title', secret: 'EN-SECRET' },
          },
        ],
      },
    });

    rq = asRq(await createAdminClient(ctx.server, enTitleUser));

    documentId = ctx.seeded.entries[0].documentId;
    await documents(ctx.server, uid, 'update', {
      documentId,
      locale: 'fr',
      data: { title: 'FR title', secret: 'FR-SECRET' },
    });
  });

  afterAll(stopAllServers);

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
