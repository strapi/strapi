/**
 * API tests for the unidirectional join-table repair.
 *
 * These tests insert bad data directly into the DB to simulate the original bug:
 * duplicated component join-table rows pointing to both the draft and the
 * published versions of the same target document for a single component instance.
 *
 * We validate that:
 * - Only the unintended duplicate is removed (published row when a draft row also exists)
 * - Legitimate rows are never deleted (single relations remain)
 * - If the component's parent does not support D&P, nothing is deleted
 */
// The repair and the join tables are what this file tests: they are used in the server (server/unidirectional-join-table-repair.js).
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../helpers';

// Note: Avoid wrapping in a transaction to prevent pool deadlocks with SQLite

type JoinRow = Record<string, Data.ID>;
type Tag = { id: Data.ID; documentId: Data.DocumentID; publishedAt: string | null };
type RelationInfo = { joinTableName: string; sourceColumn: string; targetColumn: string };
type Document = { documentId: Data.DocumentID };

let ctx: TestApp;

const SCRIPT = 'unidirectional-join-table-repair';

const TAG_UID: UID.ContentType = 'api::repair-tag.repair-tag';
const PRODUCT_UID: UID.ContentType = 'api::repair-product.repair-product';
const BOX_UID: UID.ContentType = 'api::repair-box.repair-box';
const ARTICLE_UID: UID.ContentType = 'api::repair-article.repair-article';
const REPAIR_COMPONENT_UID: UID.Component = 'default.repair-compo';
const REPAIR_INNER_COMPONENT_UID: UID.Component = 'default.repair-inner';

const innerComponentModel = {
  uid: REPAIR_INNER_COMPONENT_UID,
  collectionName: 'components_repair_inner',
  attributes: {
    rtags: {
      type: 'relation',
      relation: 'oneToMany',
      target: TAG_UID,
    },
  },
  displayName: 'repair-inner',
};

const componentModel = {
  uid: REPAIR_COMPONENT_UID,
  collectionName: 'components_repair_compo',
  attributes: {
    rtag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
    },
    rtags: {
      type: 'relation',
      relation: 'oneToMany',
      target: TAG_UID,
    },
    inner: {
      type: 'component',
      component: REPAIR_INNER_COMPONENT_UID,
    },
  },
  displayName: 'repair-compo',
};

const productModel = {
  attributes: {
    name: { type: 'string' },
    rcompo: { type: 'component', component: REPAIR_COMPONENT_UID },
  },
  draftAndPublish: true,
  displayName: 'Repair Product',
  singularName: 'repair-product',
  pluralName: 'repair-products',
};

const tagModel = {
  attributes: {
    name: { type: 'string' },
  },
  draftAndPublish: true,
  displayName: 'Repair Tag',
  singularName: 'repair-tag',
  pluralName: 'repair-tags',
};

// Non-component content type with a unidirectional many-to-many relation to tags
const articleModel = {
  attributes: {
    title: { type: 'string' },
    tags: {
      type: 'relation',
      relation: 'manyToMany',
      target: TAG_UID,
    },
  },
  draftAndPublish: true,
  displayName: 'Repair Article',
  singularName: 'repair-article',
  pluralName: 'repair-articles',
};

// Parent without D&P that still embeds the component
const boxModel = {
  attributes: {
    title: { type: 'string' },
    rcompo: { type: 'component', component: REPAIR_COMPONENT_UID },
  },
  draftAndPublish: false,
  displayName: 'Repair Box',
  singularName: 'repair-box',
  pluralName: 'repair-boxes',
};

const getRelationInfo = (uid: UID.Schema, attribute: string, label: string) =>
  runInServer<RelationInfo>(ctx.server, SCRIPT, 'relationInfo', { uid, attribute, label });

// Helper to locate component->rtags join table and its column names from metadata
const getCompoTagsRelationInfo = () =>
  getRelationInfo(REPAIR_COMPONENT_UID, 'rtags', 'Repair component');

// Helper to locate InnerComponent->rtags join table and its column names from metadata
const getInnerCompoTagsRelationInfo = () =>
  getRelationInfo(REPAIR_INNER_COMPONENT_UID, 'rtags', 'Repair inner component');

// Helper to locate Article->tags join table and its column names from metadata
const getArticleTagsRelationInfo = () => getRelationInfo(ARTICLE_UID, 'tags', 'Repair article');

const selectAll = (table: string) =>
  runInServer<JoinRow[]>(ctx.server, SCRIPT, 'selectAll', { table });

const selectWhere = (table: string, column: string, value: Data.ID) =>
  runInServer<JoinRow[]>(ctx.server, SCRIPT, 'selectWhere', { table, column, value });

const selectFirst = async (table: string, column: string, value: Data.ID) => {
  const { row } = await runInServer<{ row?: JoinRow }>(ctx.server, SCRIPT, 'selectFirst', {
    table,
    column,
    value,
  });
  return row;
};

const selectBySource = (table: string, sourceColumn: string, sourceId: Data.ID) =>
  selectWhere(table, sourceColumn, sourceId);

const insert = (table: string, row: JoinRow) =>
  runInServer(ctx.server, SCRIPT, 'insert', { table, row });

const processUnidirectionalJoinTables = () =>
  runInServer<number>(ctx.server, SCRIPT, 'processUnidirectionalJoinTables');

describe('Unidirectional join-table repair (components)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'repairs-unidirectional-join-table-repair',
      scaffold(app) {
        scaffoldServerScript(
          app,
          path.join(__dirname, 'server/unidirectional-join-table-repair.js')
        );
        scaffoldContentType(app, tagModel);
        scaffoldComponent(app, innerComponentModel);
        scaffoldComponent(app, componentModel);
        scaffoldContentType(app, productModel);
        scaffoldContentType(app, boxModel);
        scaffoldContentType(app, articleModel);
      },
    });

    // Seed baseline tag used across tests (draft+published)
    await queryDb(ctx.server, TAG_UID, 'create', {
      data: { documentId: 'GTagR', name: 'GhostTagR', publishedAt: null },
    });
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'GTagR' });
  });

  afterAll(stopAllServers);

  it('Removes duplicate published row when both draft and published exist for one component instance', async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getCompoTagsRelationInfo();

    // Get draft & published tag IDs for documentId GTagR
    const tagVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const draftTag = tagVersions.find((t) => t.publishedAt === null)!;
    const publishedTag = tagVersions.find((t) => t.publishedAt !== null)!;

    // Create draft product with a component relation to the draft tag
    const product = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'Product-with-ghost',
        rcompo: { rtags: [{ documentId: 'GTagR', status: 'draft' }] },
      },
      status: 'draft',
    });

    // There should be a single draft relation row for the component instance
    let rows = await selectAll(joinTableName);

    expect(rows.length).toBe(1);
    const draftRow = rows[0];
    expect(draftRow[targetColumn]).toBe(draftTag.id);

    // Insert an unintended duplicate pointing to the published tag for the same source
    const sourceId = draftRow[sourceColumn];
    const insertRow = { ...draftRow };
    delete insertRow.id;
    insertRow[targetColumn] = publishedTag.id;
    await insert(joinTableName, insertRow);

    rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBe(2);
    const targetIds = rows.map((r) => r[targetColumn]).sort();
    expect(targetIds).toEqual([draftTag.id, publishedTag.id].sort());

    const removed = await processUnidirectionalJoinTables();

    expect(removed).toBeGreaterThanOrEqual(1);

    // Only the published duplicate should be removed; the draft relation must remain
    rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBe(1);
    expect(rows[0][targetColumn]).toBe(draftTag.id);

    // Cleanup created product
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: product.documentId });
  });

  it('Repairs duplicates for nested component relations (inner component -> tags)', async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getInnerCompoTagsRelationInfo();

    // Get draft & published tag IDs for documentId GTagR
    const tagVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const draftTag = tagVersions.find((t) => t.publishedAt === null)!;
    const publishedTag = tagVersions.find((t) => t.publishedAt !== null)!;

    // Create draft product with a nested component relation to the draft tag
    const product = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'Product-nested-ghost',
        rcompo: { inner: { rtags: [{ documentId: 'GTagR', status: 'draft' }] } },
      },
      status: 'draft',
    });

    // There should be a single draft relation row for the INNER component instance
    let rows = await selectAll(joinTableName);

    expect(rows.length).toBe(1);
    const draftRow = rows[0];
    expect(draftRow[targetColumn]).toBe(draftTag.id);

    // Insert an unintended duplicate pointing to the published tag for the same INNER source
    const sourceId = draftRow[sourceColumn];
    const insertRow = { ...draftRow };
    delete insertRow.id;
    insertRow[targetColumn] = publishedTag.id;
    await insert(joinTableName, insertRow);

    rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBe(2);
    const targetIds = rows.map((r) => r[targetColumn]).sort();
    expect(targetIds).toEqual([draftTag.id, publishedTag.id].sort());

    const removed = await processUnidirectionalJoinTables();

    expect(removed).toBeGreaterThanOrEqual(1);

    // Only the published duplicate should be removed; the draft relation must remain
    rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBe(1);
    expect(rows[0][targetColumn]).toBe(draftTag.id);

    // Cleanup created product
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: product.documentId });
  });

  it('Does not delete single relations (safety) for draft-only or published-only', async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getCompoTagsRelationInfo();

    const tagVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const draftTag = tagVersions.find((t) => t.publishedAt === null)!;
    const publishedTag = tagVersions.find((t) => t.publishedAt !== null)!;

    // Draft-only relation: product in draft referencing draft tag
    const draftOnly = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: { name: 'Draft-only', rcompo: { rtags: [{ documentId: 'GTagR', status: 'draft' }] } },
      status: 'draft',
    });

    // Published-only relation: product in draft referencing published tag, inserted directly
    const publishedOnly = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: { name: 'Published-only', rcompo: {} },
      status: 'draft',
    });
    const getCompoId = async (documentId: Data.DocumentID) => {
      const product = await queryDb<{ rcompo: { id: Data.ID } }>(
        ctx.server,
        PRODUCT_UID,
        'findOne',
        {
          where: { documentId, publishedAt: null },
          populate: ['rcompo'],
        }
      );
      return product.rcompo.id;
    };
    const [draftOnlyRow] = await selectBySource(
      joinTableName,
      sourceColumn,
      await getCompoId(draftOnly.documentId)
    );
    const publishedOnlyRow = { ...draftOnlyRow };
    delete publishedOnlyRow.id;
    publishedOnlyRow[sourceColumn] = await getCompoId(publishedOnly.documentId);
    publishedOnlyRow[targetColumn] = publishedTag.id;
    await insert(joinTableName, publishedOnlyRow);

    // Collect rows per component instance
    const rowsAll = await selectAll(joinTableName);

    const compoIdsByName: Record<string, Data.ID> = {};
    // Find the two component instances by correlating to tag ids present
    // We find component instances having a single row pointing to draftTag or publishedTag respectively
    const bySource: Record<string, JoinRow[]> = {};
    for (const row of rowsAll) {
      const sid = row[sourceColumn];
      bySource[sid] = bySource[sid] || [];
      bySource[sid].push(row);
    }

    const sources = Object.entries(bySource).filter(([, v]) => v.length === 1);
    expect(sources.length).toBeGreaterThanOrEqual(2);

    const draftOnlySource = sources.find(([, [r]]) => r[targetColumn] === draftTag.id)![0];
    const publishedOnlySource = sources.find(([, [r]]) => r[targetColumn] === publishedTag.id)![0];
    compoIdsByName.draft = Number(draftOnlySource);
    compoIdsByName.published = Number(publishedOnlySource);

    const removed = await processUnidirectionalJoinTables();

    expect(removed).toBeGreaterThanOrEqual(0);

    // Ensure both single relations are untouched
    const draftRows = await selectBySource(joinTableName, sourceColumn, compoIdsByName.draft);

    expect(draftRows.length).toBe(1);
    expect(draftRows[0][targetColumn]).toBe(draftTag.id);

    const publishedRows = await selectBySource(
      joinTableName,
      sourceColumn,
      compoIdsByName.published
    );

    expect(publishedRows.length).toBe(1);
    expect(publishedRows[0][targetColumn]).toBe(publishedTag.id);

    // Cleanup
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: draftOnly.documentId });
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: publishedOnly.documentId });
  });

  it("Does not delete when component's parent does not support D&P (safety)", async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getCompoTagsRelationInfo();

    const tagVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const draftTag = tagVersions.find((t) => t.publishedAt === null)!;
    const publishedTag = tagVersions.find((t) => t.publishedAt !== null)!;

    // Create a Box (no D&P) with component relation to a draft tag via documents service
    const boxEntry = await documents<Document>(ctx.server, BOX_UID, 'create', {
      data: {
        title: 'No-DP-Box',
        rcompo: {
          rtag: { documentId: 'GTagR', status: 'draft' },
          rtags: [{ documentId: 'GTagR', status: 'draft' }],
        },
      },
    });

    // Find the component instance id directly from the join table using the draft target
    const rowForDraft = await selectFirst(joinTableName, targetColumn, draftTag.id);

    expect(rowForDraft).toBeDefined();
    const sourceId = rowForDraft![sourceColumn];

    // Confirm at least one join row exists for this component instance
    let rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBeGreaterThanOrEqual(1);
    const draftRow = rowForDraft;

    // Insert a published duplicate for the same component instance
    const duplicate = { ...draftRow };
    delete duplicate.id;
    duplicate[targetColumn] = publishedTag.id;
    await insert(joinTableName, duplicate);

    rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBe(2);

    // Run repair - should skip because parent (BOX) has no draftAndPublish
    const removed = await processUnidirectionalJoinTables();

    expect(removed).toBeGreaterThanOrEqual(0);

    // Both rows must remain
    rows = await selectBySource(joinTableName, sourceColumn, sourceId);

    expect(rows.length).toBe(2);

    // Cleanup created box entry
    await documents(ctx.server, BOX_UID, 'delete', { documentId: boxEntry.documentId });
  });

  it('Cleans duplicates across multiple component instances in a single run', async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getCompoTagsRelationInfo();

    // Resolve draft and published tag ids
    const tagVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const draftTag = tagVersions.find((t) => t.publishedAt === null)!;
    const publishedTag = tagVersions.find((t) => t.publishedAt !== null)!;

    // Create two draft products each linking the component to the draft tag (distinct component instances)
    const prodA = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: { name: 'Multi-A', rcompo: { rtags: [{ documentId: 'GTagR', status: 'draft' }] } },
      status: 'draft',
    });
    const prodB = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: { name: 'Multi-B', rcompo: { rtags: [{ documentId: 'GTagR', status: 'draft' }] } },
      status: 'draft',
    });

    // Identify the two component instances by selecting rows pointing to the draft tag
    const draftRowsAll = await selectWhere(joinTableName, targetColumn, draftTag.id);
    expect(draftRowsAll.length).toBeGreaterThanOrEqual(2);

    // Take two distinct sources
    const uniqueSources: Data.ID[] = [];
    for (const r of draftRowsAll) {
      const sid = r[sourceColumn];
      if (!uniqueSources.includes(sid)) uniqueSources.push(sid);
      if (uniqueSources.length === 2) break;
    }
    expect(uniqueSources.length).toBe(2);

    // For each source, insert a duplicate row pointing to the published tag
    for (const srcId of uniqueSources) {
      const baseRow = draftRowsAll.find((r) => r[sourceColumn] === srcId)!;
      const dup = { ...baseRow };
      delete dup.id;
      dup[targetColumn] = publishedTag.id;
      await insert(joinTableName, dup);
    }

    // Sanity: each selected source should now have both draft and published
    for (const srcId of uniqueSources) {
      const rows = await selectBySource(joinTableName, sourceColumn, srcId);
      const targets = rows.map((r) => r[targetColumn]);
      expect(targets).toEqual(expect.arrayContaining([draftTag.id, publishedTag.id]));
    }

    // Run repair once, should remove the published duplicates for both sources
    const removed = await processUnidirectionalJoinTables();
    expect(removed).toBeGreaterThanOrEqual(2);

    // Verify only the draft relation remains for each source
    for (const srcId of uniqueSources) {
      const rows = await selectBySource(joinTableName, sourceColumn, srcId);
      expect(rows.length).toBe(1);
      expect(rows[0][targetColumn]).toBe(draftTag.id);
    }

    // Cleanup products
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: prodA.documentId });
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: prodB.documentId });
  });

  it('Only removes per-document published duplicates; different documents remain linked', async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getCompoTagsRelationInfo();

    // Create a second tag document so we can link two different documents from the same component instance
    await queryDb(ctx.server, TAG_UID, 'create', {
      data: { documentId: 'GTagS', name: 'GhostTagS', publishedAt: null },
    });
    await documents(ctx.server, TAG_UID, 'publish', { documentId: 'GTagS' });

    const tagRVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const tagSVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagS' },
    });
    const draftR = tagRVersions.find((t) => t.publishedAt === null)!;
    const publishedR = tagRVersions.find((t) => t.publishedAt !== null)!;
    const draftS = tagSVersions.find((t) => t.publishedAt === null)!;
    const publishedS = tagSVersions.find((t) => t.publishedAt !== null)!;

    // One product with a component instance
    const product = await documents<Document>(ctx.server, PRODUCT_UID, 'create', {
      data: {
        name: 'Mixed-targets',
        rcompo: { rtags: [{ documentId: 'GTagR', status: 'draft' }] },
      },
      status: 'draft',
    });

    // Identify the source component instance (row pointing to draftR)
    const baseRow = await selectFirst(joinTableName, targetColumn, draftR.id);
    expect(baseRow).toBeDefined();
    const sourceId = baseRow![sourceColumn];

    // Insert a second row linking to another document (GTagS) using the draft version — legitimate
    const rowToS = { ...baseRow };
    delete rowToS.id;
    rowToS[targetColumn] = draftS.id;
    await insert(joinTableName, rowToS);

    // Also add a published link for GTagS to simulate mixed states across different documents (still legitimate)
    const rowToSPublished = { ...baseRow };
    delete rowToSPublished.id;
    rowToSPublished[targetColumn] = publishedS.id;
    await insert(joinTableName, rowToSPublished);

    // Sanity: we now have at least 3 rows for the same source (R-draft, S-draft, S-published)
    let rows = await selectBySource(joinTableName, sourceColumn, sourceId);
    expect(rows.length).toBeGreaterThanOrEqual(3);

    // Add the duplicate for R document: publishedR to make sure only that published duplicate is removed
    const rowToRPublished = { ...baseRow };
    delete rowToRPublished.id;
    rowToRPublished[targetColumn] = publishedR.id;
    await insert(joinTableName, rowToRPublished);

    rows = await selectBySource(joinTableName, sourceColumn, sourceId);
    // We should have at least: R-draft, R-published, S-draft, S-published
    expect(rows.length).toBeGreaterThanOrEqual(4);

    const removed = await processUnidirectionalJoinTables();
    // Only the published duplicate for document R (which has both draft+published) should be removed
    expect(removed).toBeGreaterThanOrEqual(1);

    // Post-conditions: R-draft remains; S-draft remains; S-published is also removed (per-document rule)
    const after = await selectBySource(joinTableName, sourceColumn, sourceId);
    const targetIds = after.map((r) => r[targetColumn]);
    expect(after.length).toBe(2);
    expect(targetIds).toEqual(expect.arrayContaining([draftR.id, draftS.id]));
    expect(targetIds).not.toEqual(expect.arrayContaining([publishedR.id, publishedS.id]));

    // Cleanup created product and secondary tag document
    await documents(ctx.server, PRODUCT_UID, 'delete', { documentId: product.documentId });
    await documents(ctx.server, TAG_UID, 'delete', { documentId: 'GTagS' });
  });

  it('Repairs duplicates on a non-component unidirectional many-to-many relation', async () => {
    const { joinTableName, sourceColumn, targetColumn } = await getArticleTagsRelationInfo();

    // Ensure baseline tag (GTagR) exists and get its versions
    const tagVersions = await queryDb<Tag[]>(ctx.server, TAG_UID, 'findMany', {
      where: { documentId: 'GTagR' },
    });
    const draftTag = tagVersions.find((t) => t.publishedAt === null)!;
    const publishedTag = tagVersions.find((t) => t.publishedAt !== null)!;

    // Create a draft article linking to draft tag via documents service
    const article = await documents<Document>(ctx.server, ARTICLE_UID, 'create', {
      data: { title: 'Article-1', tags: [{ documentId: 'GTagR', status: 'draft' }] },
      status: 'draft',
    });

    // Load the join row for this article->draftTag
    const initial = await selectFirst(joinTableName, targetColumn, draftTag.id);
    expect(initial).toBeDefined();
    const sourceId = initial![sourceColumn];

    // Insert unintended duplicate pointing to the published tag
    const dup = { ...initial };
    delete dup.id;
    dup[targetColumn] = publishedTag.id;
    await insert(joinTableName, dup);

    // Sanity check
    let rows = await selectBySource(joinTableName, sourceColumn, sourceId);
    expect(rows.length).toBe(2);

    const removed = await processUnidirectionalJoinTables();
    expect(removed).toBeGreaterThanOrEqual(1);

    // Expect only the draft relation to remain
    rows = await selectBySource(joinTableName, sourceColumn, sourceId);
    expect(rows.length).toBe(1);
    expect(rows[0][targetColumn]).toBe(draftTag.id);

    // Cleanup article
    await documents(ctx.server, ARTICLE_UID, 'delete', { documentId: article.documentId });
  });
});
