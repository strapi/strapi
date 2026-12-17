/**
 * AI translations start in the background when the default locale is saved. A component or dynamic
 * zone that is not localized is shared by every locale: the translation must leave it as it is, in
 * the locales it writes and, through the i18n sync, in the source locale.
 */
import type { Data, Struct, UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
  documents,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
  TEST_AI_PROVIDER_ENV_VAR,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const SHARED_FIRST_UID: UID.ContentType = 'api::shared-first.shared-first';
const SHARED_LAST_UID: UID.ContentType = 'api::shared-last.shared-last';
const HIDDEN_UID: UID.ContentType = 'api::hidden-shared.hidden-shared';
const BLOCK_UID: UID.Component = 'shared.block';
const SECTION_UID: UID.Component = 'shared.section';

const localized = { i18n: { localized: true } };
const notLocalized = { i18n: { localized: false } };

let ctx: TestApp;
let admin: Client;

const sharedAttributes: Struct.SchemaAttributes = {
  sharedBlock: { type: 'component', component: BLOCK_UID, pluginOptions: notLocalized },
  sharedBlocks: {
    type: 'component',
    component: BLOCK_UID,
    repeatable: true,
    pluginOptions: notLocalized,
  },
  sharedZone: { type: 'dynamiczone', components: [BLOCK_UID], pluginOptions: notLocalized },
};

const localizedAttributes: Struct.SchemaAttributes = {
  title: { type: 'string', pluginOptions: localized },
  localizedBlock: { type: 'component', component: BLOCK_UID, pluginOptions: localized },
};

const shared = {
  sharedBlock: { text: 'Shared', amount: 1, flag: true },
  sharedBlocks: [
    { text: 'Shared 1', amount: 2, flag: true },
    { text: 'Shared 2', amount: 3, flag: false },
  ],
  sharedZone: [{ __component: BLOCK_UID, text: 'Shared zone', amount: 4, flag: true }],
};

const populate = {
  sharedBlock: true,
  sharedBlocks: true,
  sharedZone: { on: { [BLOCK_UID]: true } },
  localizedBlock: true,
};

const readLocale = (uid: UID.ContentType, documentId: Data.DocumentID, locale: string) =>
  documents(ctx.server, uid, 'findOne', { documentId, locale, populate });

beforeAll(async () => {
  ctx = await setupApp({
    name: 'i18n-ai-translations-shared-components',
    env: { [TEST_AI_PROVIDER_ENV_VAR]: 'fake' },
    scaffold(app) {
      scaffoldComponent(app, {
        uid: BLOCK_UID,
        displayName: 'block',
        attributes: {
          text: { type: 'string' },
          amount: { type: 'integer' },
          flag: { type: 'boolean' },
        },
      });
      scaffoldComponent(app, {
        uid: SECTION_UID,
        displayName: 'section',
        attributes: {
          name: { type: 'string' },
          hiddenBlock: { type: 'component', component: BLOCK_UID, visible: false },
        },
      });
      // Which fields reach the AI provider can depend on the order of the attributes
      scaffoldContentType(app, {
        singularName: 'shared-first',
        pluralName: 'shared-firsts',
        displayName: 'Shared first',
        draftAndPublish: true,
        pluginOptions: localized,
        attributes: { ...sharedAttributes, ...localizedAttributes },
      });
      scaffoldContentType(app, {
        singularName: 'shared-last',
        pluralName: 'shared-lasts',
        displayName: 'Shared last',
        draftAndPublish: true,
        pluginOptions: localized,
        attributes: { ...localizedAttributes, ...sharedAttributes },
      });
      scaffoldContentType(app, {
        singularName: 'hidden-shared',
        pluralName: 'hidden-shareds',
        displayName: 'Hidden shared',
        draftAndPublish: true,
        pluginOptions: localized,
        attributes: {
          title: { type: 'string', pluginOptions: localized },
          meta: {
            type: 'component',
            component: BLOCK_UID,
            visible: false,
            pluginOptions: notLocalized,
          },
          section: { type: 'component', component: SECTION_UID, pluginOptions: notLocalized },
        },
      });
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      locales: [
        { name: 'French', code: 'fr' },
        { name: 'German', code: 'de' },
      ],
    },
  });
  admin = await createAdminClient(ctx.server, SUPER_ADMIN);
});

afterAll(stopAllServers);

describeIfFeature(
  'cms-byok-ai',
  () => ctx?.server,
  'i18n - AI translations',
  () => {
    const setAiTranslations = async (aiLocalizations: boolean) => {
      const res = await admin.put('/i18n/settings', { body: { aiLocalizations } });
      expect(res.status).toBe(200);
    };

    const waitForTranslations = (uid: UID.ContentType, documentId: Data.DocumentID) =>
      vi.waitFor(
        async () => {
          const res = await admin.get(
            `/i18n/ai-localization-jobs/collection-types/${uid}/${documentId}`
          );
          expect(res.body.data?.status).toBe('completed');
        },
        { timeout: 10_000, interval: 100 }
      );

    test.each([
      { uid: SHARED_FIRST_UID, order: 'before' },
      { uid: SHARED_LAST_UID, order: 'after' },
    ])(
      'keep the components shared by all locales, declared $order the localized one',
      async ({ uid }) => {
        const url = `/content-manager/collection-types/${uid}`;

        // Two locales saved by hand, with AI translations off. German has no entry yet.
        await setAiTranslations(false);
        const created = await admin.post(url, {
          query: { locale: 'en' },
          body: { ...shared, title: 'Hello', localizedBlock: { text: 'Local', flag: true } },
        });
        expect(created.status).toBe(201);
        const { documentId } = created.body.data;

        const french = await admin.put(`${url}/${documentId}`, {
          query: { locale: 'fr' },
          body: { title: 'Bonjour', localizedBlock: { text: 'Local FR', flag: false } },
        });
        expect(french.status).toBe(200);
        expect(await readLocale(uid, documentId, 'fr')).toMatchObject(shared);

        await setAiTranslations(true);
        const saved = await admin.put(`${url}/${documentId}`, {
          query: { locale: 'en' },
          body: { title: 'Hello again' },
        });
        expect(saved.status).toBe(200);
        await waitForTranslations(uid, documentId);

        expect(await readLocale(uid, documentId, 'en')).toMatchObject({
          ...shared,
          title: 'Hello again',
          localizedBlock: { text: 'Local', flag: true },
        });
        expect(await readLocale(uid, documentId, 'fr')).toMatchObject({
          ...shared,
          title: '[fr] Hello again',
          localizedBlock: { text: '[fr] Local', flag: false },
        });
        expect(await readLocale(uid, documentId, 'de')).toMatchObject({
          ...shared,
          title: '[de] Hello again',
          localizedBlock: { text: '[de] Local', flag: true },
        });
      }
    );

    // The document service doesn't fill a new locale with attributes that are not visible, so
    // only the locales that exist are checked.
    test('keep the shared components that are not visible in the locales that exist', async () => {
      const hidden = {
        meta: { text: 'Meta', amount: 5, flag: true },
        section: { name: 'Section', hiddenBlock: { text: 'Nested', amount: 6, flag: true } },
      };

      // The content manager doesn't write attributes that are not visible
      await setAiTranslations(false);
      const { documentId } = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        HIDDEN_UID,
        'create',
        {
          locale: 'en',
          data: { ...hidden, title: 'Hello' },
        }
      );
      await documents(ctx.server, HIDDEN_UID, 'update', {
        documentId,
        locale: 'fr',
        data: { ...hidden, title: 'Bonjour' },
      });

      await setAiTranslations(true);
      const saved = await admin.put(
        `/content-manager/collection-types/${HIDDEN_UID}/${documentId}`,
        { query: { locale: 'en' }, body: { title: 'Hello again' } }
      );
      expect(saved.status).toBe(200);
      await waitForTranslations(HIDDEN_UID, documentId);

      const read = (locale: string) =>
        documents(ctx.server, HIDDEN_UID, 'findOne', {
          documentId,
          locale,
          populate: { meta: true, section: { populate: { hiddenBlock: true } } },
        });
      expect(await read('en')).toMatchObject({ ...hidden, title: 'Hello again' });
      expect(await read('fr')).toMatchObject({ ...hidden, title: '[fr] Hello again' });
      expect(await read('de')).toMatchObject({ title: '[de] Hello again' });
    });
  }
);
