import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { Database } from '@strapi/database';

import { transformContentTypesToModels } from '../../../utils/transform-content-types-to-models';
import { findComponentParent, getParentSchemasForComponent } from '../components';

/**
 * `findComponentParent` reads the `_cmps` join tables with `db.drizzle()`: the same lookups on a
 * real SQLite database, on both query engines.
 */

const PAGE_UID = 'api::page.page';
const POST_UID = 'api::post.post';
const LINK_UID = 'shared.link';
const CARD_UID = 'shared.card';

const contentTypes: Record<string, any> = {
  [PAGE_UID]: {
    uid: PAGE_UID,
    modelType: 'contentType',
    modelName: 'page',
    collectionName: 'parents_pages',
    options: { draftAndPublish: true },
    attributes: { blocks: { type: 'dynamiczone', components: [LINK_UID, CARD_UID] } },
  },
  [POST_UID]: {
    uid: POST_UID,
    modelType: 'contentType',
    modelName: 'post',
    collectionName: 'parents_posts',
    options: { draftAndPublish: false },
    attributes: { links: { type: 'component', component: LINK_UID, repeatable: true } },
  },
};

const components: Record<string, any> = {
  [LINK_UID]: {
    uid: LINK_UID,
    modelType: 'component',
    modelName: 'link',
    collectionName: 'components_shared_links',
    attributes: { url: { type: 'string' } },
  },
  [CARD_UID]: {
    uid: CARD_UID,
    modelType: 'component',
    modelName: 'card',
    collectionName: 'components_shared_cards',
    attributes: { link: { type: 'component', component: LINK_UID } },
  },
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-component-parents-'));
const databases: Database[] = [];
let dbCount = 0;

afterAll(async () => {
  await Promise.all(databases.map((db) => db.destroy()));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const setup = async (engine: 'knex' | 'drizzle') => {
  dbCount += 1;
  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: path.join(tmpDir, `parents-${dbCount}.db`) },
      useNullAsDefault: true,
    },
    settings: { engine, runMigrations: false, migrations: { dir: path.join(tmpDir, 'm') } },
  } as any);
  databases.push(db);

  await db.init({
    models: transformContentTypesToModels(
      [...Object.values(contentTypes), ...Object.values(components)],
      db.metadata.identifiers
    ),
  });
  await db.schema.create();

  global.strapi = { db, contentTypes, components } as any;

  return db;
};

describe.each(['knex', 'drizzle'] as const)('findComponentParent on the %s engine', (engine) => {
  it('finds the parent linking an instance of the component type', async () => {
    const db = await setup(engine);
    const linkSchema = components[LINK_UID];
    const parents = getParentSchemasForComponent(linkSchema);

    const [linkA, linkB, linkC] = [
      await db.query(LINK_UID).create({ data: { url: 'a' } }),
      await db.query(LINK_UID).create({ data: { url: 'b' } }),
      await db.query(LINK_UID).create({ data: { url: 'c' } }),
    ];
    const card = await db.query(CARD_UID).create({
      data: { link: { id: linkC.id, __pivot: { field: 'link', component_type: LINK_UID } } },
    });
    const page = await db.query(PAGE_UID).create({
      data: {
        blocks: [
          {
            id: linkA.id,
            __component: LINK_UID,
            __pivot: { field: 'blocks', component_type: LINK_UID },
          },
          // a card with the id of link B: only rows of the link type may match
          {
            id: card.id,
            __component: CARD_UID,
            __pivot: { field: 'blocks', component_type: CARD_UID },
          },
        ],
      },
    });
    const post = await db.query(POST_UID).create({
      data: {
        links: [{ id: linkB.id, __pivot: { field: 'links', component_type: LINK_UID } }],
      },
    });

    expect(card.id).toBe(linkA.id);

    await expect(findComponentParent(linkSchema, linkA.id, parents)).resolves.toEqual({
      uid: PAGE_UID,
      table: 'parents_pages',
      parentId: page.id,
    });
    await expect(findComponentParent(linkSchema, linkB.id, parents)).resolves.toEqual({
      uid: POST_UID,
      table: 'parents_posts',
      parentId: post.id,
    });
    await expect(findComponentParent(linkSchema, linkC.id, parents)).resolves.toEqual({
      uid: CARD_UID,
      table: 'components_shared_cards',
      parentId: card.id,
    });
    await expect(findComponentParent(linkSchema, 9999, parents)).resolves.toBeNull();

    // inside a transaction, explicit or from the context
    await db.transaction(async ({ trx }) => {
      await expect(
        findComponentParent(linkSchema, String(linkB.id), parents, { trx })
      ).resolves.toMatchObject({ uid: POST_UID, parentId: post.id });
      await expect(findComponentParent(linkSchema, linkB.id, parents)).resolves.toMatchObject({
        uid: POST_UID,
      });
    });
  });
});
