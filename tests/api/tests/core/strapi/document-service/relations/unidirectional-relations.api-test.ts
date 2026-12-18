/**
 * Unidirectional relations need special handling when publishing/un publishing.
 *
 * When publishing or un publishing an entry, other entries with a relation targeting this one might lose its relation.
 * This is only the case with unidirectional relations, but not bidirectional relations.
 */
// The Document Service is what this file tests: it calls it through `documents()` and a server
// script, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';
import type { Fixture } from '../../utils/fixtures';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const SCRIPT = 'unidirectional-relations';

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const INNER_COMPONENT_UID: UID.Component = 'default.inner';

/** What `publish` and `discardDraft` return. */
interface PublishResult {
  documentId: Data.DocumentID;
  entries: Fixture[];
}

type Row = Record<string, unknown>;

type TagVersion = { id: Data.ID; publishedAt: string | null };

/** `SELECT * FROM <table>`, in the server. */
const selectAll = (table: string) => runInServer<Row[]>(ctx.server, SCRIPT, 'selectAll', { table });

/** `connection(table).select('*').whereIn(column, values)`, in the server. */
const selectWhereIn = (table: string, column: string, values: Data.ID[]) =>
  runInServer<Row[]>(ctx.server, SCRIPT, 'selectWhereIn', { table, column, values });

const findTagVersions = (documentId: Data.DocumentID) =>
  queryDb<TagVersion[]>(ctx.server, TAG_UID, 'findMany', { where: { documentId } });

const populate = {
  tag: true,
  tags: true,
  compo: {
    populate: {
      tag: true,
      tags: true,
      inner: {
        populate: {
          tags: true,
        },
      },
    },
  },
};

const innerComponentModel: ComponentDefinition = {
  uid: INNER_COMPONENT_UID,
  attributes: {
    tags: {
      type: 'relation',
      relation: 'oneToMany',
      target: TAG_UID,
    },
  },
  displayName: 'inner',
};

const componentModel: ComponentDefinition = {
  uid: 'default.compo',
  attributes: {
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
    },
    tags: {
      type: 'relation',
      relation: 'oneToMany',
      target: TAG_UID,
    },
    inner: {
      type: 'component',
      component: INNER_COMPONENT_UID,
    },
  },
  displayName: 'compo',
};

const productModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
    },
    tags: {
      type: 'relation',
      relation: 'oneToMany',
      target: TAG_UID,
    },
    compo: {
      type: 'component',
      component: 'default.compo',
    },
  },
  draftAndPublish: true,
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
};

const tagModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
  },
  draftAndPublish: true,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

describe('Document Service unidirectional relations', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-unidirectional-relations',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/unidirectional-relations.js'));
        scaffoldContentType(app, tagModel);
        scaffoldComponent(app, innerComponentModel);
        scaffoldComponent(app, componentModel);
        scaffoldContentType(app, productModel);
      },
    });

    // TAGS
    await queryDb(ctx.server, TAG_UID, 'createMany', {
      data: [
        { documentId: 'Tag1', name: 'Tag1', publishedAt: null },
        { documentId: 'Tag2', name: 'Tag2', publishedAt: null },
        { documentId: 'Tag3', name: 'Tag3', publishedAt: null },
      ],
    });

    // PRODUCTS
    const product = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'Product1',
        tag: { documentId: 'Tag1' },
        tags: [{ documentId: 'Tag1' }, { documentId: 'Tag2' }],
        compo: {
          tag: { documentId: 'Tag1' },
          inner: { tags: [{ documentId: 'Tag1' }, { documentId: 'Tag2' }] },
        },
      },
    });

    // Publish tag1
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag1' });
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag2' });

    // Publish product
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: product.documentId });
  });

  afterAll(stopAllServers);

  testInTransaction('Sync unidirectional relations on publish', async () => {
    // Publish tag. Product1 relations should target the new published tags id
    const tag1 = await documents<PublishResult>(ctx.server, TAG_UID, 'publish', {
      documentId: 'Tag1',
    });
    const tag1Id = tag1.entries[0].id;
    const tag2 = await documents<PublishResult>(ctx.server, TAG_UID, 'publish', {
      documentId: 'Tag2',
    });
    const tag2Id = tag2.entries[0].id;

    const product1 = await documents<Fixture | null>(ctx.server, PRODUCT_UID, 'findFirst', {
      filters: { name: 'Product1' },
      populate,
      status: 'published',
    });

    expect(product1).toMatchObject({
      name: 'Product1',
      tag: { id: tag1Id },
      tags: [{ id: tag1Id }, { id: tag2Id }],
      compo: { tag: { id: tag1Id }, inner: { tags: [{ id: tag1Id }, { id: tag2Id }] } },
    });
  });

  testInTransaction('Sync unidirectional relations on discard', async () => {
    // Discard tag. Product1 relations should target the new draft tags id
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag1' });
    const tag1 = await documents<PublishResult>(ctx.server, TAG_UID, 'discardDraft', {
      documentId: 'Tag1',
    });
    const tag1Id = tag1.entries[0].id;

    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag2' });
    const tag2 = await documents<PublishResult>(ctx.server, TAG_UID, 'discardDraft', {
      documentId: 'Tag2',
    });
    const tag2Id = tag2.entries[0].id;

    const product1 = await documents<Fixture | null>(ctx.server, PRODUCT_UID, 'findFirst', {
      filters: { name: 'Product1' },
      populate,
      status: 'draft',
    });

    expect(product1).toMatchObject({
      name: 'Product1',
      tag: { id: tag1Id },
      tags: [{ id: tag1Id }, { id: tag2Id }],
      compo: { tag: { id: tag1Id }, inner: { tags: [{ id: tag1Id }, { id: tag2Id }] } },
    });
  });

  /**
   * Publish with 550 unidirectional relations (GH#25198): exercises document-service
   * batchInsert path so each batch stays ≤500 on SQLite.
   * Tags are published first so that when we publish the product, relation id resolution
   * finds published tag ids (same-status rule for DP); the 550 join rows are then inserted in batches.
   */
  testInTransaction(
    'Publish product with 550 tags (batched unidirectional relation sync)',
    async () => {
      const count = 550;
      await queryDb(ctx.server, TAG_UID, 'createMany', {
        data: Array.from({ length: count }, (_, i) => ({
          name: `TagBatch${i}`,
          documentId: `TagBatch${i}`,
          publishedAt: null,
        })),
      });

      for (let i = 0; i < count; i += 1) {
        await documents(ctx.server, TAG_UID, 'publish', { documentId: `TagBatch${i}` });
      }

      const product = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
        data: {
          name: 'Product550Tags',
          tags: Array.from({ length: count }, (_, i) => ({ documentId: `TagBatch${i}` })),
        },
      });

      await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: product.documentId });

      const published = await documents<Fixture | null>(ctx.server, PRODUCT_UID, 'findFirst', {
        filters: { name: 'Product550Tags' },
        populate: { tags: true },
        status: 'published',
      });
      expect(published).toBeDefined();
      expect(published!.tags).toHaveLength(count);
    },
    120000
  );

  test('Should not create orphaned relations for a draft and publish content-type when updating from the parent side', async () => {
    const joinTableName = 'components_default_compos_tags_lnk';

    // Step 1: Create Product with component tag relation (draft)
    const testProduct = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'GhostRelationBugTest',
        compo: {
          tags: [{ documentId: 'Tag3' }], // Component relation to Tag (still in draft)
        },
      },
    });

    // Check join table after step 1
    let joinTableRows = await selectAll(joinTableName);

    // 1 entry is created for draft to draft
    expect(joinTableRows.length).toBe(1);

    // Step 2: Publish Tag FIRST - this triggers ghost relation creation
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag3' });

    // Check join table after step 2
    joinTableRows = await selectAll(joinTableName);

    // No new entry should be created in the join table
    expect(joinTableRows.length).toBe(1);

    // Step 3: Publish Product - creates published component version
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: testProduct.documentId });

    // Check join table after step 3
    joinTableRows = await selectAll(joinTableName);

    // 1 entry should be created (2 total) in the join table for published to published
    expect(joinTableRows.length).toBe(2);

    // Cleanup - Delete the entry
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: testProduct.documentId });

    joinTableRows = await selectAll(joinTableName);
    expect(joinTableRows.length).toBe(0);
  });

  test('Should not create orphaned relations for a draft and publish content-type when updating from the relation side', async () => {
    const joinTableName = 'components_default_compos_tags_lnk';

    // Step 1: Create and publish a tag
    await documents(ctx.server, TAG_UID, 'create', {
      data: {
        name: 'Tag4',
        documentId: 'Tag4',
      },
    });
    const tag = await documents<PublishResult>(ctx.server, TAG_UID, 'publish', {
      documentId: 'Tag4',
    });
    const tagId = tag.entries[0].id;

    // Step 2: Create Product with component tag relation (published)
    const testProduct = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'GhostRelationBugTest',
        compo: {
          tags: [{ id: tagId }], // Component relation to Tag (published)
        },
      },
    });

    // Step 3: Poublish the product
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: testProduct.documentId });

    // Check join table after step 1
    let joinTableRows = await selectAll(joinTableName);

    // Expect 2 entries (draft to draft, published to published)
    expect(joinTableRows.length).toBe(2);

    // Step 4: Update the tag and publish
    await documents(ctx.server, TAG_UID, 'update', { documentId: 'Tag4', name: 'Tag4 update' });
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag4' });

    // Check join table after step 4
    joinTableRows = await selectAll(joinTableName);

    // No new entry should be created in the join table
    expect(joinTableRows.length).toBe(2);

    // Step 5: Republish the parent
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: testProduct.documentId });

    // Check join table after step 5
    joinTableRows = await selectAll(joinTableName);

    // No new entry should be created in the join table
    expect(joinTableRows.length).toBe(2);

    // Cleanup - Delete the entry
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: testProduct.documentId });

    joinTableRows = await selectAll(joinTableName);
    expect(joinTableRows.length).toBe(0);
  });

  // Helpers to resolve the nested component (inner) join table info at runtime
  const getInnerJoinInfo = () =>
    runInServer<{ joinTableName: string; targetColumn: string }>(
      ctx.server,
      SCRIPT,
      'innerJoinInfo'
    );

  test('Should not create orphaned relations for nested component when updating from the parent side', async () => {
    const { joinTableName, targetColumn } = await getInnerJoinInfo();

    // Step 1: Create Product with nested component tag relation (draft)
    const testProduct = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'NestedGhostRelationParent',
        compo: { inner: { tags: [{ documentId: 'Tag3' }] } },
      },
    });

    // Load Tag3 versions and filter join table rows by Tag3 document ids
    let tag3Versions = await findTagVersions('Tag3');
    const tag3Draft = tag3Versions.find((t) => t.publishedAt === null)!;

    // 1 entry is created for draft to draft (only draft id exists at this stage)
    let joinTableRows = await selectWhereIn(joinTableName, targetColumn, [tag3Draft.id]);
    expect(joinTableRows.length).toBe(1);

    // Step 2: Publish Tag FIRST
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag3' });

    tag3Versions = await findTagVersions('Tag3');
    const tag3DraftAfter = tag3Versions.find((t) => t.publishedAt === null)!;
    const tag3PubAfter = tag3Versions.find((t) => t.publishedAt !== null)!;

    // Still 1 row for Tag3 (should not create extra rows yet)
    joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
      tag3DraftAfter.id,
      tag3PubAfter.id,
    ]);
    expect(joinTableRows.length).toBe(1);

    // Step 3: Publish Product - creates published component version
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: testProduct.documentId });

    joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
      tag3DraftAfter.id,
      tag3PubAfter.id,
    ]);
    expect(joinTableRows.length).toBe(2);

    // Cleanup
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: testProduct.documentId });
    joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
      tag3DraftAfter.id,
      tag3PubAfter.id,
    ]);
    expect(joinTableRows.length).toBe(0);
  });

  test('Should not create orphaned relations for nested component when updating from the relation side', async () => {
    const { joinTableName, targetColumn } = await getInnerJoinInfo();

    // Step 1: Create and publish a tag
    await documents(ctx.server, TAG_UID, 'create', { data: { name: 'Tag5', documentId: 'Tag5' } });
    const tag = await documents<PublishResult>(ctx.server, TAG_UID, 'publish', {
      documentId: 'Tag5',
    });
    const tagPublishedId = tag.entries[0].id;
    const tag5Versions = await findTagVersions('Tag5');
    const tag5Draft = tag5Versions.find((t) => t.publishedAt === null)!;
    const tag5Published = tag5Versions.find((t) => t.publishedAt !== null)!;

    // Step 2: Create Product with nested component tag relation (published)
    const testProduct = await documents<Fixture>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'NestedGhostRelationRel',
        compo: { inner: { tags: [{ id: tagPublishedId }] } },
      },
    });

    // Step 3: Publish the product
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: testProduct.documentId });

    // Expect 2 entries (draft and published) for Tag5 document (either id)
    let joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
      tag5Draft.id,
      tag5Published.id,
    ]);
    expect(joinTableRows.length).toBe(2);

    // Step 4: Update the tag and publish
    await documents(ctx.server, TAG_UID, 'update', { documentId: 'Tag5', name: 'Tag5 update' });
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'Tag5' });

    // Re-fetch Tag5 versions since publish created new ids
    {
      const updatedTag5Versions = await findTagVersions('Tag5');
      const newDraft = updatedTag5Versions.find((t) => t.publishedAt === null)!;
      const newPublished = updatedTag5Versions.find((t) => t.publishedAt !== null)!;

      joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
        newDraft.id,
        newPublished.id,
      ]);
      expect(joinTableRows.length).toBe(2);
    }

    // Step 5: Republish the parent
    await documents(ctx.server, PRODUCT_UID, 'publish', { documentId: testProduct.documentId });

    // Re-check using current Tag5 ids after republishing the parent
    {
      const currentTag5Versions = await findTagVersions('Tag5');
      const curDraft = currentTag5Versions.find((t) => t.publishedAt === null)!;
      const curPublished = currentTag5Versions.find((t) => t.publishedAt !== null)!;

      joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
        curDraft.id,
        curPublished.id,
      ]);
      expect(joinTableRows.length).toBe(2);
    }

    // Cleanup - Delete the entry
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: testProduct.documentId });
    joinTableRows = await selectWhereIn(joinTableName, targetColumn, [
      tag5Draft.id,
      tag5Published.id,
    ]);
    expect(joinTableRows.length).toBe(0);
  });
});
