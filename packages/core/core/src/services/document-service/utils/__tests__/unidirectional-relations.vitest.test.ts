import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { Database, drizzleOrm } from '@strapi/database';
import type { UID } from '@strapi/types';

import { transformContentTypesToModels } from '../../../../utils/transform-content-types-to-models';
import { load, sync } from '../unidirectional-relations';

const { asc, inArray } = drizzleOrm;

const NODE_UID: UID.ContentType = 'api::node.node';
const ARTICLE_UID: UID.ContentType = 'api::article.article';
const PAGE_UID: UID.ContentType = 'api::page.page';
const LINK_UID: UID.Component = 'shared.link';

const contentTypes: Record<string, any> = {
  [NODE_UID]: {
    uid: NODE_UID,
    modelType: 'contentType',
    modelName: 'node',
    collectionName: 'nodes',
    options: { draftAndPublish: true },
    attributes: {
      locale: { type: 'string' },
      publishedAt: { type: 'datetime' },
      // unidirectional self-relation
      related: { type: 'relation', relation: 'manyToMany', target: NODE_UID },
      articles: {
        type: 'relation',
        relation: 'manyToMany',
        target: ARTICLE_UID,
        mappedBy: 'authors',
      },
    },
  },
  [ARTICLE_UID]: {
    uid: ARTICLE_UID,
    modelType: 'contentType',
    modelName: 'article',
    collectionName: 'articles',
    options: { draftAndPublish: true },
    attributes: {
      locale: { type: 'string' },
      publishedAt: { type: 'datetime' },
      primaryNode: { type: 'relation', relation: 'manyToOne', target: NODE_UID },
      // bidirectional: handled by bidirectionalRelations, skipped here
      authors: {
        type: 'relation',
        relation: 'manyToMany',
        target: NODE_UID,
        inversedBy: 'articles',
      },
    },
  },
  [PAGE_UID]: {
    uid: PAGE_UID,
    modelType: 'contentType',
    modelName: 'page',
    collectionName: 'pages',
    options: { draftAndPublish: false },
    attributes: {
      nodes: { type: 'relation', relation: 'manyToMany', target: NODE_UID },
    },
  },
};

const components: Record<string, any> = {
  [LINK_UID]: {
    uid: LINK_UID,
    modelType: 'component',
    modelName: 'link',
    collectionName: 'components_shared_links',
    attributes: {
      node: { type: 'relation', relation: 'oneToOne', target: NODE_UID },
    },
  },
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-unidirectional-relations-'));
let dbCount = 0;
let db: Database;

const PUBLISHED_AT = '2024-01-01 00:00:00.000';

const joinTableOf = (uid: string, attribute: string) =>
  (db.metadata.get(uid).attributes[attribute] as any).joinTable;

const insert = (tableName: string, rows: Record<string, unknown>[]) =>
  db.insertInBatches(tableName, rows);

/**
 * Node n: draft 1, published 2 (being published again). Node m: draft 3, published 4.
 * Links to the published node 2: from node 4, from itself, from article 11, from page 21.
 * Links to the draft node 1: from node 3, from article 10, from pages 20 and 21, from link 30.
 */
const seed = async () => {
  await insert('nodes', [
    { id: 1, document_id: 'n', locale: '', published_at: null },
    { id: 2, document_id: 'n', locale: '', published_at: PUBLISHED_AT },
    { id: 3, document_id: 'm', locale: '', published_at: null },
    { id: 4, document_id: 'm', locale: '', published_at: PUBLISHED_AT },
  ]);
  await insert('articles', [
    { id: 10, document_id: 'a', locale: '', published_at: null },
    { id: 11, document_id: 'a', locale: '', published_at: PUBLISHED_AT },
  ]);
  await insert('pages', [
    { id: 20, document_id: 'p' },
    { id: 21, document_id: 'q' },
  ]);
  await insert('components_shared_links', [{ id: 30 }]);

  const nodeLinks = joinTableOf(NODE_UID, 'related').name;
  await insert(nodeLinks, [
    { id: 1, node_id: 4, inv_node_id: 2, node_ord: 1 },
    { id: 2, node_id: 2, inv_node_id: 2, node_ord: 2 },
    { id: 3, node_id: 3, inv_node_id: 1, node_ord: 3 },
  ]);
  await insert(joinTableOf(ARTICLE_UID, 'primaryNode').name, [
    { id: 1, article_id: 11, node_id: 2 },
    { id: 2, article_id: 10, node_id: 1 },
  ]);
  await insert(joinTableOf(ARTICLE_UID, 'authors').name, [
    { id: 1, article_id: 11, node_id: 2, node_ord: 1 },
  ]);
  await insert(joinTableOf(PAGE_UID, 'nodes').name, [
    { id: 1, page_id: 21, node_id: 2, node_ord: 1 },
    { id: 2, page_id: 20, node_id: 1, node_ord: 2 },
    { id: 3, page_id: 21, node_id: 1, node_ord: 3 },
  ]);
  await insert(joinTableOf(LINK_UID, 'node').name, [{ id: 1, link_id: 30, node_id: 1 }]);
};

const rowsOf = async (tableName: string) => {
  const table = db.table(tableName) as any;
  return db.drizzle().select().from(table).orderBy(asc(table.id));
};

const summary = (updates: Awaited<ReturnType<typeof load>>) =>
  updates.map(({ joinTable, relations }) => ({ table: joinTable.name, relations }));

describe('unidirectional-relations', () => {
  beforeEach(async () => {
    dbCount += 1;
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(tmpDir, `unidirectional-${dbCount}.db`) },
        useNullAsDefault: true,
      },
      settings: { runMigrations: false, migrations: { dir: path.join(tmpDir, 'migrations') } },
    } as any);

    const models = transformContentTypesToModels(
      [...Object.values(contentTypes), ...Object.values(components)],
      db.metadata.identifiers
    );
    await db.init({ models });
    await db.schema.create();

    global.strapi = { db, contentTypes, components } as any;

    await seed();
  });

  afterEach(async () => {
    await db.destroy();
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('load', () => {
    it('captures the unidirectional links to the old versions, and the links to the new versions of types without draft & publish', async () => {
      const filterRelationsToPropagate = vi.fn(
        async (relations: Record<string, any>[]) => relations
      );

      const result = await load(
        NODE_UID,
        { oldVersions: [{ id: 2, locale: '' }], newVersions: [{ id: 1, locale: '' }] },
        { filterRelationsToPropagate }
      );

      expect(summary(result)).toEqual([
        // the self-link 2→2 is left to selfReferentialRelations
        {
          table: 'nodes_related_lnk',
          relations: [{ id: 1, node_id: 4, inv_node_id: 2, node_ord: 1 }],
        },
        { table: 'articles_primary_node_lnk', relations: [{ id: 1, article_id: 11, node_id: 2 }] },
        { table: 'pages_nodes_lnk', relations: [{ id: 1, page_id: 21, node_id: 2, node_ord: 1 }] },
        // page 20 only links to the new version; page 21 already links to the old one
        { table: 'pages_nodes_lnk', relations: [{ page_id: 20, node_id: 1, node_ord: 2 }] },
        { table: 'components_shared_links_node_lnk', relations: [{ link_id: 30, node_id: 1 }] },
      ]);

      // called once per join table of a model without draft & publish, with the transaction
      expect(filterRelationsToPropagate).toHaveBeenCalledTimes(2);
      expect(filterRelationsToPropagate).toHaveBeenCalledWith(
        [
          { id: 2, page_id: 20, node_id: 1, node_ord: 2 },
          { id: 3, page_id: 21, node_id: 1, node_ord: 3 },
        ],
        contentTypes[PAGE_UID],
        expect.anything()
      );
    });

    it('keeps only the relations the filter returns', async () => {
      const result = await load(
        NODE_UID,
        { oldVersions: [{ id: 2, locale: '' }], newVersions: [{ id: 1, locale: '' }] },
        { filterRelationsToPropagate: async () => [] }
      );

      expect(result.map(({ joinTable }) => joinTable.name)).toEqual([
        'nodes_related_lnk',
        'articles_primary_node_lnk',
        'pages_nodes_lnk',
      ]);
    });

    it('captures self-referential links whose source is not being republished', async () => {
      const result = await load(NODE_UID, {
        oldVersions: [{ id: 1, locale: '' }],
        newVersions: [{ id: 2, locale: '' }],
      });

      expect(summary(result)[0]).toEqual({
        table: 'nodes_related_lnk',
        relations: [{ id: 3, node_id: 3, inv_node_id: 1, node_ord: 3 }],
      });
    });

    it('captures nothing when there are no old versions', async () => {
      const result = await load(NODE_UID, { oldVersions: [], newVersions: [] });

      expect(result).toEqual([]);
    });
  });

  describe('sync', () => {
    it('re-points the captured links to the new versions', async () => {
      const relations = await load(NODE_UID, {
        oldVersions: [{ id: 2, locale: '' }],
        newVersions: [{ id: 1, locale: '' }],
      });

      // publish deletes the old published version (its links go with it) and creates a new one
      for (const { name } of [
        joinTableOf(NODE_UID, 'related'),
        joinTableOf(ARTICLE_UID, 'primaryNode'),
        joinTableOf(PAGE_UID, 'nodes'),
      ]) {
        const table = db.table(name) as any;
        const column = name === 'nodes_related_lnk' ? table.inv_node_id : table.node_id;
        await db
          .drizzle()
          .delete(table)
          .where(inArray(column, [2]));
      }
      await insert('nodes', [{ id: 5, document_id: 'n', locale: '', published_at: PUBLISHED_AT }]);

      await sync(
        [
          { id: 2, locale: '' },
          { id: 1, locale: '' },
        ],
        [{ id: 5, locale: '' }],
        relations
      );

      // the captured rows keep their ids, the links to the new versions get new ones
      expect(await rowsOf('nodes_related_lnk')).toEqual([
        { id: 1, node_id: 4, inv_node_id: 5, node_ord: 1 },
        { id: 3, node_id: 3, inv_node_id: 1, node_ord: 3 },
      ]);
      expect(await rowsOf('articles_primary_node_lnk')).toEqual([
        { id: 1, article_id: 11, node_id: 5 },
        { id: 2, article_id: 10, node_id: 1 },
      ]);
      expect(await rowsOf('pages_nodes_lnk')).toEqual([
        { id: 1, page_id: 21, node_id: 5, node_ord: 1 },
        { id: 2, page_id: 20, node_id: 1, node_ord: 2 },
        { id: 3, page_id: 21, node_id: 1, node_ord: 3 },
        { id: 4, page_id: 20, node_id: 5, node_ord: 2 },
      ]);
      expect(await rowsOf('components_shared_links_node_lnk')).toEqual([
        { id: 1, link_id: 30, node_id: 1 },
        { id: 2, link_id: 30, node_id: 5 },
      ]);
    });
  });
});
