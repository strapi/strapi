import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const UID_PAGE: UID.ContentType = 'api::page.page';
const UID_MENU: UID.ContentType = 'api::menu.menu';
const UID_HOMEPAGE: UID.ContentType = 'api::homepage.homepage';
const UID_SETTINGS: UID.ContentType = 'api::settings.settings';

const nonDefaultLocale = 'fr';

// Page: Draft & Publish + i18n (issue #26897)
const pageModel: ContentTypeDefinition = {
  displayName: 'Page',
  singularName: 'page',
  pluralName: 'pages',
  draftAndPublish: true,
  pluginOptions: {
    i18n: { localized: true },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: { i18n: { localized: true } },
    },
  },
};

// Menu: NO Draft & Publish + i18n, one-way relation to Page (issue #26897)
const menuModel: ContentTypeDefinition = {
  displayName: 'Menu',
  singularName: 'menu',
  pluralName: 'menus',
  draftAndPublish: false,
  pluginOptions: {
    i18n: { localized: true },
  },
  attributes: {
    page: {
      type: 'relation',
      relation: 'oneToOne',
      target: UID_PAGE,
    },
  },
};

// Homepage: single type, same shape as Menu (issue #26897)
const homepageModel: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'Homepage',
  singularName: 'homepage',
  pluralName: 'homepages',
  draftAndPublish: false,
  pluginOptions: {
    i18n: { localized: true },
  },
  attributes: {
    page: {
      type: 'relation',
      relation: 'oneToOne',
      target: UID_PAGE,
    },
  },
};

// Settings: single type, dedicated to the "only exists in a non-default locale" case
// (Homepage already gets an 'en' version created by an earlier test in this file)
const settingsModel: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'Settings',
  singularName: 'settings',
  pluralName: 'settings-entries',
  draftAndPublish: false,
  pluginOptions: {
    i18n: { localized: true },
  },
  attributes: {
    page: {
      type: 'relation',
      relation: 'oneToOne',
      target: UID_PAGE,
    },
  },
};

describe('CM API - countDraftRelations on a non-D&P i18n content type (issue #26897)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-draft-relations-non-dp-i18n',
      scaffold(app) {
        for (const model of [pageModel, menuModel, homepageModel, settingsModel]) {
          scaffoldContentType(app, model);
        }
      },
      seed: {
        locales: [{ code: nonDefaultLocale, name: `French (${nonDefaultLocale})` }],
        adminUsers: [SUPER_ADMIN],
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('returns 200 with the draft relation count when counting in a non-default locale', async () => {
    // 1. Page in default locale (en)
    const {
      body: { data: pageEn },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_PAGE}`,
      body: { title: 'Home' },
    });

    // 2. Page localized to fr
    const localizePageRes = await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${UID_PAGE}/${pageEn.documentId}`,
      qs: { locale: nonDefaultLocale },
      body: { title: 'Accueil' },
    });
    expect(localizePageRes.statusCode).toBe(200);

    // 3. Menu in default locale (en) with the page relation
    const {
      body: { data: menuEn },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_MENU}`,
      body: { page: pageEn.documentId },
    });

    // 4. Localize the menu to fr, also filling the page relation
    const localizeRes = await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${UID_MENU}/${menuEn.documentId}`,
      qs: { locale: nonDefaultLocale },
      body: { page: pageEn.documentId },
    });
    expect(localizeRes.statusCode).toBe(200);

    // 5. Count draft relations in the non-default locale -> the fr page is still a draft
    const countRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${UID_MENU}/${menuEn.documentId}/actions/countDraftRelations`,
      qs: { locale: nonDefaultLocale },
    });

    expect(countRes.statusCode).toBe(200);
    expect(countRes.body.data).toMatchObject({ unpublishedRelations: 1, draftM2mLinks: 0 });
  });

  test('returns 200 with zero counts when the requested locale does not exist yet', async () => {
    // Menu exists only in the default locale (en)
    const {
      body: { data: menuEn },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_MENU}`,
      body: {},
    });

    // Switching to a locale that does not exist yet still triggers a count
    const countRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${UID_MENU}/${menuEn.documentId}/actions/countDraftRelations`,
      qs: { locale: nonDefaultLocale },
    });

    expect(countRes.statusCode).toBe(200);
    expect(countRes.body.data).toMatchObject({ unpublishedRelations: 0, draftM2mLinks: 0 });
  });

  test('returns 200 with zero counts for a single type whose requested locale does not exist yet', async () => {
    // Homepage exists only in the default locale (en)
    const createRes = await rq({
      method: 'PUT',
      url: `/content-manager/single-types/${UID_HOMEPAGE}`,
      body: {},
    });
    expect(createRes.statusCode).toBe(200);

    const countRes = await rq({
      method: 'GET',
      url: `/content-manager/single-types/${UID_HOMEPAGE}/actions/countDraftRelations`,
      qs: { locale: nonDefaultLocale },
    });

    expect(countRes.statusCode).toBe(200);
    expect(countRes.body.data).toMatchObject({ unpublishedRelations: 0, draftM2mLinks: 0 });
  });

  test('returns 200 with zero counts when the document exists only in a non-default locale', async () => {
    // Menu created directly in fr, skipping the default 'en' locale entirely
    const {
      body: { data: menuFr },
    } = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_MENU}`,
      qs: { locale: nonDefaultLocale },
      body: {},
    });

    // Requesting the DEFAULT locale (en), which was never created for this document.
    // The document DOES exist (in fr), so this should be 200 with zero counts, not 404.
    const countRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${UID_MENU}/${menuFr.documentId}/actions/countDraftRelations`,
      qs: { locale: 'en' },
    });

    expect(countRes.statusCode).toBe(200);
    expect(countRes.body.data).toMatchObject({ unpublishedRelations: 0, draftM2mLinks: 0 });
  });

  test('returns 200 with zero counts for a single type that exists only in a non-default locale', async () => {
    // Settings created directly in fr, skipping the default 'en' locale entirely
    const createRes = await rq({
      method: 'PUT',
      url: `/content-manager/single-types/${UID_SETTINGS}`,
      qs: { locale: nonDefaultLocale },
      body: {},
    });
    expect(createRes.statusCode).toBe(200);

    // Requesting the DEFAULT locale (en), which was never created for this single type.
    // The document DOES exist (in fr), so this should be 200 with zero counts, not 404.
    const countRes = await rq({
      method: 'GET',
      url: `/content-manager/single-types/${UID_SETTINGS}/actions/countDraftRelations`,
      qs: { locale: 'en' },
    });

    expect(countRes.statusCode).toBe(200);
    expect(countRes.body.data).toMatchObject({ unpublishedRelations: 0, draftM2mLinks: 0 });
  });

  test('still returns 404 when the document does not exist in any locale', async () => {
    const countRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${UID_MENU}/does-not-exist/actions/countDraftRelations`,
      qs: { locale: nonDefaultLocale },
    });

    expect(countRes.statusCode).toBe(404);
  });
});
