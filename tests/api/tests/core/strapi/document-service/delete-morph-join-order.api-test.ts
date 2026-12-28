// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createTestInTransaction } from '../utils/db-reset';
import type { Fixture } from '../utils/fixtures';
import { createMinimalArticleCategoryResources } from './resources/minimal-article-category';
import {
  CATEGORY_UID,
  setupDocumentServiceApp,
  type DocumentServiceApp,
  type Resources,
} from './utils';

/** Content-type used only in this file: manyToMany before morphToMany in attribute order */
const LINK_ORDER_TEST_UID: UID.ContentType = 'api::linkordertest.linkordertest';

const linkOrderTestContentType: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'link_order_tests',
  singularName: 'linkordertest',
  pluralName: 'linkordertests',
  displayName: 'Link order test content-type',
  description: '',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    categories: {
      type: 'relation',
      relation: 'manyToMany',
      target: CATEGORY_UID,
    },
    z_morph_m: {
      type: 'relation',
      relation: 'morphMany',
      target: LINK_ORDER_TEST_UID,
      morphBy: 'z_morph_tm',
    },
    z_morph_tm: {
      type: 'relation',
      relation: 'morphToMany',
    },
  },
};

const baseResources = createMinimalArticleCategoryResources();

const resources: Resources = {
  locales: baseResources.locales,
  components: baseResources.components,
  contentTypes: [...baseResources.contentTypes, linkOrderTestContentType],
  fixtures: [
    ...baseResources.fixtures,
    { model: 'linkordertest', uid: LINK_ORDER_TEST_UID, entries: [] },
  ],
};

let ctx: DocumentServiceApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

/** The join table rows of `z_morph_tm` for the entry `id`, read with knex. */
const findMorphJoinRows = (id: Data.ID) =>
  runInServer<Fixture[]>(ctx.server, 'delete-morph-join-order', 'morphJoinRows', {
    uid: LINK_ORDER_TEST_UID,
    attribute: 'z_morph_tm',
    id,
  });

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-delete-morph-join-order',
    resources,
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/delete-morph-join-order.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Document Service - Delete morph join order', () => {
  testInTransaction(
    'Removes morphToMany join rows when a manyToMany field is ordered before morphToMany (#25857)',
    async () => {
      const morphTargetEntry = await documents<Fixture>(ctx.server, LINK_ORDER_TEST_UID, 'create', {
        data: { title: 'Polymorphic link target' },
      });

      const entryWithMorphs = await documents<Fixture>(ctx.server, LINK_ORDER_TEST_UID, 'create', {
        data: {
          title: 'Entry with category and morph link',
          categories: ['Cat1'],
          z_morph_tm: {
            connect: [
              {
                documentId: morphTargetEntry.documentId,
                __type: LINK_ORDER_TEST_UID,
              },
            ],
          },
        },
      });

      const entryRow = await queryDb<Fixture | null>(ctx.server, LINK_ORDER_TEST_UID, 'findOne', {
        where: { documentId: entryWithMorphs.documentId },
      });
      expect(entryRow).not.toBeNull();

      const rowsBefore = await findMorphJoinRows(entryRow!.id);

      expect(rowsBefore.length).toBeGreaterThan(0);

      await documents(ctx.server, LINK_ORDER_TEST_UID, 'delete', {
        documentId: entryWithMorphs.documentId,
        locale: '*',
      });

      const rowsAfter = await findMorphJoinRows(entryRow!.id);

      expect(rowsAfter).toHaveLength(0);
    }
  );
});
