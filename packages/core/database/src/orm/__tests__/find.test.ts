/**
 * Differential tests of the Drizzle read path: the same params run on the Knex engine
 * (`db.query(uid).findMany`) and on the Drizzle one (`findMany`) over the same SQLite file, and
 * must return the same results.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../..';
import { buildDrizzleTables } from '../tables';
import { buildDrizzleRelations } from '../relations';
import { createOrmConnection, type OrmConnection } from '../connection';
import { findMany, count, type FindContext, type FindParams } from '../query/find';
import { insertRows, updateRows, deleteRows, findIds } from '../query/write';
import { processData } from '../../entity-manager';
import type { Model } from '../../types';

const ARTICLE = 'api::article.article';
const AUTHOR = 'api::author.author';
const TAG = 'api::tag.tag';
const SEO = 'default.seo';
const CTA = 'default.cta';
const REMARK = 'api::remark.remark';
const FILE = 'plugin::upload.file';

const base = (uid: string, tableName: string, attributes: Record<string, unknown>): Model =>
  ({
    uid,
    tableName,
    singularName: uid.split('.').pop()!,
    attributes: { id: { type: 'increments' }, ...attributes },
  }) as Model;

const componentJoinTable = (field: string) => ({
  name: 'articles_cmps',
  joinColumn: { name: 'entity_id', referencedColumn: 'id' },
  on: { field },
  orderColumnName: 'order',
  orderBy: { order: 'asc' },
  pivotColumns: ['entity_id', 'cmp_id', 'field', 'component_type'],
});

const models: Model[] = [
  base(ARTICLE, 'articles', {
    title: { type: 'string' },
    views: { type: 'integer' },
    flag: { type: 'boolean' },
    meta: { type: 'json' },
    publishedAt: { type: 'datetime' },
    documentId: { type: 'string' },
    updatedAt: { type: 'datetime' },
    author: { type: 'relation', relation: 'manyToOne', target: AUTHOR, inversedBy: 'articles' },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG, inversedBy: 'articles' },
    seo: {
      type: 'relation',
      relation: 'oneToOne',
      target: SEO,
      joinTable: {
        ...componentJoinTable('seo'),
        inverseJoinColumn: { name: 'cmp_id', referencedColumn: 'id' },
      },
    },
    cta: {
      type: 'relation',
      relation: 'oneToOne',
      target: CTA,
      joinTable: {
        ...componentJoinTable('cta'),
        inverseJoinColumn: { name: 'cmp_id', referencedColumn: 'id' },
      },
    },
    // like the i18n `localizations`: rows sharing a column, without the rows already loaded
    siblings: {
      type: 'relation',
      relation: 'oneToMany',
      target: ARTICLE,
      unstable_virtual: true,
      joinColumn: {
        name: 'flag',
        referencedColumn: 'flag',
        referencedTable: 'articles',
        on: ({ results }: { results: Array<{ id: number }> }) => ({
          id: { $notIn: results.map((r) => r.id) },
        }),
      },
    },
    cover: { type: 'relation', relation: 'morphOne', target: FILE, morphBy: 'related' },
    remarks: { type: 'relation', relation: 'morphMany', target: REMARK, morphBy: 'subject' },
    blocks: {
      type: 'relation',
      relation: 'morphToMany',
      joinTable: {
        ...componentJoinTable('blocks'),
        morphColumn: {
          idColumn: { name: 'cmp_id', referencedColumn: 'id' },
          typeColumn: { name: 'component_type' },
          typeField: '__component',
        },
      },
    },
  }),
  base(AUTHOR, 'authors', {
    name: { type: 'string' },
    articles: { type: 'relation', relation: 'oneToMany', target: ARTICLE, mappedBy: 'author' },
  }),
  base(TAG, 'tags', {
    name: { type: 'string' },
    articles: { type: 'relation', relation: 'manyToMany', target: ARTICLE, mappedBy: 'tags' },
  }),
  base(FILE, 'files', {
    name: { type: 'string' },
    related: { type: 'relation', relation: 'morphToMany' },
  }),
  base(REMARK, 'remarks', {
    text: { type: 'string' },
    subject: { type: 'relation', relation: 'morphToOne' },
  }),
  base(SEO, 'components_default_seos', { metaTitle: { type: 'string' } }),
  base(CTA, 'components_default_ctas', { label: { type: 'string' } }),
  base('articles_cmps', 'articles_cmps', {
    entity_id: { type: 'integer', column: { unsigned: true } },
    cmp_id: { type: 'integer', column: { unsigned: true } },
    component_type: { type: 'string' },
    field: { type: 'string' },
    order: { type: 'float', column: { unsigned: true, defaultTo: null } },
  }),
];

describe('Drizzle findMany matches the Knex engine', () => {
  let dir: string;
  let db: Database;
  let orm: OrmConnection;
  let ctx: FindContext;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-orm-find-'));
    const filename = path.join(dir, 'data.db');

    db = new Database({
      connection: { client: 'sqlite', connection: { filename }, useNullAsDefault: true },
      settings: { migrations: { dir: path.join(dir, 'migrations') } },
    } as any);
    await db.init({ models });
    await db.schema.sync();

    const knex = db.connection;
    const meta = db.metadata.get(ARTICLE);
    const tagsLink = (meta.attributes.tags as any).joinTable;
    const authorLink = (meta.attributes.author as any).joinTable;

    await knex('authors').insert([{ name: 'Ann' }, { name: 'Bob' }]);
    await knex('tags').insert([{ name: 'x' }, { name: 'y' }, { name: 'Z_%' }]);
    // documents: d1 is published with a newer draft (modified), d2 is a draft only
    await knex('articles').insert([
      {
        title: 'Hello world',
        views: 10,
        flag: true,
        meta: '{"a":1}',
        published_at: '2024-01-01',
        document_id: 'd1',
        updated_at: '2024-01-01',
      },
      {
        title: 'hello again',
        views: 5,
        flag: false,
        meta: null,
        published_at: null,
        document_id: 'd1',
        updated_at: '2024-02-01',
      },
      {
        title: '100% Z_% match',
        views: null,
        flag: true,
        meta: '[1,2]',
        published_at: null,
        document_id: 'd2',
        updated_at: '2024-01-01',
      },
    ]);
    await knex(authorLink.name).insert([
      { [authorLink.joinColumn.name]: 1, [authorLink.inverseJoinColumn.name]: 2, article_ord: 1 },
      { [authorLink.joinColumn.name]: 2, [authorLink.inverseJoinColumn.name]: 1, article_ord: 1 },
      { [authorLink.joinColumn.name]: 3, [authorLink.inverseJoinColumn.name]: 1, article_ord: 2 },
    ]);
    const tagRow = (article: number, tag: number, tagOrd: number, articleOrd: number) => ({
      [tagsLink.joinColumn.name]: article,
      [tagsLink.inverseJoinColumn.name]: tag,
      [tagsLink.orderColumnName]: tagOrd,
      [tagsLink.inverseOrderColumnName]: articleOrd,
    });
    await knex(tagsLink.name).insert([
      tagRow(1, 2, 1, 1),
      tagRow(1, 1, 2, 1),
      tagRow(1, 3, 3, 1),
      tagRow(2, 1, 1, 2),
    ]);
    await knex('components_default_seos').insert([
      { meta_title: 'SEO 1' },
      { meta_title: 'SEO 2' },
    ]);
    await knex('files').insert([{ name: 'a.png' }, { name: 'b.png' }]);
    await knex('files_related_mph').insert([
      { file_id: 2, related_id: 1, related_type: ARTICLE, field: 'cover', order: 1 },
      { file_id: 1, related_id: 2, related_type: ARTICLE, field: 'cover', order: 1 },
      { file_id: 1, related_id: 3, related_type: TAG, field: 'cover', order: 1 },
    ]);
    await knex('remarks').insert([
      { text: 'r1', target_id: 1, target_type: ARTICLE },
      { text: 'r2', target_id: 1, target_type: ARTICLE },
      { text: 'r3', target_id: 1, target_type: TAG },
    ]);
    await knex('components_default_ctas').insert([{ label: 'Buy' }, { label: 'Read' }]);
    await knex('articles_cmps').insert([
      { entity_id: 1, cmp_id: 1, component_type: SEO, field: 'seo', order: 1 },
      { entity_id: 2, cmp_id: 2, component_type: SEO, field: 'seo', order: 1 },
      { entity_id: 1, cmp_id: 2, component_type: CTA, field: 'blocks', order: 2 },
      { entity_id: 1, cmp_id: 2, component_type: SEO, field: 'blocks', order: 1 },
      { entity_id: 1, cmp_id: 1, component_type: CTA, field: 'blocks', order: 3 },
      { entity_id: 2, cmp_id: 2, component_type: CTA, field: 'cta', order: 1 },
    ]);

    const tables = buildDrizzleTables(db.schema.schema, { dialect: 'sqlite' });
    const relations = buildDrizzleRelations(db.metadata, tables);
    orm = await createOrmConnection({ client: 'sqlite', connection: { filename }, relations });
    ctx = { metadata: db.metadata, dialect: 'sqlite', db: orm.db };
  });

  afterAll(async () => {
    await orm?.close();
    await db?.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cases: Array<[string, string, FindParams]> = [
    ['all rows', ARTICLE, { orderBy: { id: 'asc' } }],
    ['select', ARTICLE, { select: ['title', 'views'], orderBy: 'id' }],
    [
      'scalar order and paging',
      ARTICLE,
      { orderBy: [{ views: 'desc' }, 'id'], limit: 2, offset: 1 },
    ],
    ['$eq / $ne', ARTICLE, { where: { title: { $ne: 'Hello world' } }, orderBy: 'id' }],
    ['$containsi', ARTICLE, { where: { title: { $containsi: 'HELLO' } }, orderBy: 'id' }],
    ['$contains escapes LIKE', ARTICLE, { where: { title: { $contains: 'Z_%' } }, orderBy: 'id' }],
    ['$startsWith', ARTICLE, { where: { title: { $startsWith: 'hello' } }, orderBy: 'id' }],
    ['$eqi', ARTICLE, { where: { title: { $eqi: 'HELLO AGAIN' } }, orderBy: 'id' }],
    ['_q search', ARTICLE, { _q: 'HELLO', orderBy: 'id' }],
    ['_q search escapes LIKE', ARTICLE, { _q: 'Z_%', orderBy: 'id' }],
    ['_q numeric', ARTICLE, { _q: '10', orderBy: 'id' }],
    ['$in list', ARTICLE, { where: { id: [1, 3] }, orderBy: 'id' }],
    ['$null', ARTICLE, { where: { publishedAt: { $null: true } }, orderBy: 'id' }],
    ['$notNull', ARTICLE, { where: { views: { $notNull: true } }, orderBy: 'id' }],
    ['$between', ARTICLE, { where: { views: { $between: [4, 9] } }, orderBy: 'id' }],
    ['boolean cast', ARTICLE, { where: { flag: 'true' }, orderBy: 'id' }],
    [
      '$or / $not',
      ARTICLE,
      { where: { $or: [{ views: { $gt: 6 } }, { $not: { flag: true } }] }, orderBy: 'id' },
    ],
    ['relation by id', ARTICLE, { where: { author: 1 }, orderBy: 'id' }],
    ['relation by $in', ARTICLE, { where: { tags: { $in: [2, 3] } }, orderBy: 'id' }],
    ['relation $null', ARTICLE, { where: { tags: { $null: true } }, orderBy: 'id' }],
    ['relation $notNull', ARTICLE, { where: { tags: { $notNull: true } }, orderBy: 'id' }],
    ['relation id $null', ARTICLE, { where: { tags: { id: { $null: true } } }, orderBy: 'id' }],
    // the Knex engine's LEFT JOIN gives a row without a relation a row of NULLs to match
    [
      'relation column $null',
      ARTICLE,
      { where: { author: { name: { $null: true } } }, orderBy: 'id' },
    ],
    [
      'relation column $null or value',
      ARTICLE,
      { where: { author: { $or: [{ name: null }, { name: 'Bob' }] } }, orderBy: 'id' },
    ],
    [
      'relation column $notNull false',
      ARTICLE,
      { where: { tags: { name: { $notNull: false } } }, orderBy: 'id' },
    ],
    [
      'relation column $not of a value',
      ARTICLE,
      { where: { author: { $not: { name: 'Bob' } } }, orderBy: 'id' },
    ],
    [
      'nested relation column $null',
      TAG,
      { where: { articles: { author: { name: { $null: true } } } }, orderBy: 'id' },
    ],
    ['media $eq', ARTICLE, { where: { cover: { $eq: 2 } }, orderBy: 'id' }],
    ['joinColumn with an on function', ARTICLE, { populate: { siblings: true }, orderBy: 'id' }],
    [
      'joinColumn with an on function, select',
      ARTICLE,
      { populate: { siblings: { select: ['title'] } }, where: { id: 1 } },
    ],
    ['offset without a limit', ARTICLE, { orderBy: 'id', offset: 1 }],
    [
      'populate of one owner with an offset and limit -1',
      ARTICLE,
      { populate: { tags: { offset: 1, limit: -1 } }, where: { id: 1 } },
    ],
    [
      'root $not of a relation',
      ARTICLE,
      { where: { $not: { author: { name: 'Bob' } } }, orderBy: 'id' },
    ],
    [
      'root $not of a to-many relation',
      ARTICLE,
      { where: { $not: { tags: { name: 'x' } } }, orderBy: 'id' },
    ],
    ['root $not of a null relation', ARTICLE, { where: { $not: { author: null } }, orderBy: 'id' }],
    [
      'root $not of a $notNull relation',
      ARTICLE,
      { where: { $not: { tags: { $notNull: true } } }, orderBy: 'id' },
    ],
    [
      'root $not of a media',
      ARTICLE,
      { where: { $not: { cover: { name: 'a.png' } } }, orderBy: 'id' },
    ],
    [
      'two orders through one relation',
      TAG,
      { orderBy: [{ articles: { views: 'desc' } }, { articles: { title: 'asc' } }, { id: 'asc' }] },
    ],
    [
      'two orders through one relation, nested',
      AUTHOR,
      {
        orderBy: [{ articles: { tags: { name: 'desc' } } }, { articles: { title: 'asc' } }, 'id'],
      },
    ],
    ['a column sorted twice', ARTICLE, { orderBy: [{ flag: 'asc' }, { flag: 'desc' }, 'id'] }],
    ['status', ARTICLE, { orderBy: ['status', 'id'] }],
    ['status desc', ARTICLE, { orderBy: [{ status: 'desc' }, { id: 'asc' }] }],
    ['empty $and', ARTICLE, { where: { $and: [] }, orderBy: 'id' }],
    ['empty $or', ARTICLE, { where: { $or: [] }, orderBy: 'id' }],
    ['$or with an empty filter', ARTICLE, { where: { $or: [{}, { views: 5 }] }, orderBy: 'id' }],
    ['empty $not', ARTICLE, { where: { $not: {} }, orderBy: 'id' }],
    ['media fields', ARTICLE, { where: { cover: { name: 'a.png' } }, orderBy: 'id' }],
    ['media $null', ARTICLE, { where: { cover: { $null: true } }, orderBy: 'id' }],
    ['media populate', ARTICLE, { populate: ['cover'], orderBy: 'id' }],
    ['relation null', AUTHOR, { where: { articles: null }, orderBy: 'id' }],
    ['component $null', ARTICLE, { where: { seo: { $null: true } }, orderBy: 'id' }],
    ['relation fields', ARTICLE, { where: { tags: { name: 'x' } }, orderBy: 'id' }],
    ['nested relation', TAG, { where: { articles: { author: { name: 'Bob' } } }, orderBy: 'id' }],
    ['order by relation', ARTICLE, { orderBy: [{ author: { name: 'desc' } }, { id: 'asc' }] }],
    ['populate all', ARTICLE, { populate: true, orderBy: 'id' }],
    ['populate paths', AUTHOR, { populate: ['articles.tags', 'articles.author'], orderBy: 'id' }],
    [
      'populate with sort and filter',
      ARTICLE,
      {
        populate: { tags: { orderBy: { name: 'desc' }, where: { name: { $ne: 'y' } } } },
        orderBy: 'id',
      },
    ],
    ['populate count', ARTICLE, { populate: { tags: { count: true } }, orderBy: 'id' }],
    [
      'populate with select',
      ARTICLE,
      {
        populate: {
          author: { select: ['name'] },
          tags: { select: ['name'] },
          seo: { select: ['metaTitle'] },
        },
        orderBy: 'id',
      },
    ],
    [
      'inverse populate with select',
      AUTHOR,
      { populate: { articles: { select: ['title'] } }, orderBy: 'id' },
    ],
    ['select with populate', ARTICLE, { select: ['title'], populate: ['author'], orderBy: 'id' }],
    ['component', ARTICLE, { populate: { seo: { select: ['metaTitle'] } }, orderBy: 'id' }],
    ['two components in one join table', ARTICLE, { populate: ['seo', 'cta'], orderBy: 'id' }],
    [
      'filter on a component',
      ARTICLE,
      { where: { cta: { label: 'Read' } }, orderBy: { seo: { metaTitle: 'asc' } } },
    ],
    ['morphMany of a morphToOne', ARTICLE, { populate: { remarks: true }, orderBy: 'id' }],
    [
      'morphMany of a morphToOne, select without the morph column',
      ARTICLE,
      { populate: { remarks: { select: ['text'] } }, orderBy: 'id' },
    ],
    ['dynamic zone', ARTICLE, { populate: { blocks: true }, orderBy: 'id' }],
    [
      'dynamic zone with on',
      ARTICLE,
      { populate: { blocks: { on: { [CTA]: { select: ['label'] } } } } as any, orderBy: 'id' },
    ],
    [
      'dynamic zone with on and where',
      ARTICLE,
      {
        populate: {
          blocks: { on: { [CTA]: { select: ['id'], where: { label: 'Read' } } } },
        } as any,
        orderBy: 'id',
      },
    ],
  ];

  test.each(cases)('%s', async (_name, uid, params) => {
    const expected = await db.query(uid as any).findMany(structuredClone(params) as any);
    const actual = await findMany(uid, structuredClone(params), ctx);

    expect(actual).toEqual(expected);
  });

  test('writes rows the Knex engine reads back', async () => {
    const wctx = { ...ctx, tables: buildDrizzleTables(db.schema.schema, { dialect: 'sqlite' }) };
    const meta = db.metadata.get(ARTICLE);
    const data = { title: 'Written', views: 7, flag: true, meta: { b: [1] } };

    const [id] = await insertRows(ARTICLE, [processData(meta, data, { withDefaults: true })], wctx);
    expect(await db.query(ARTICLE).findOne({ where: { id } })).toMatchObject({ id, ...data });

    const ids = await findIds(ARTICLE, { where: { title: { $eq: 'Written' } } }, wctx);
    expect(ids).toEqual([id]);

    await updateRows(ARTICLE, ids, processData(meta, { views: 8, flag: false }), wctx);
    expect(await db.query(ARTICLE).findOne({ where: { id } })).toMatchObject({
      views: 8,
      flag: false,
    });

    await deleteRows(ARTICLE, ids, wctx);
    expect(await db.query(ARTICLE).findOne({ where: { id } })).toBeNull();
  });

  test('count', async () => {
    const where = { tags: { name: { $in: ['x', 'y'] } } };
    expect(await count(ARTICLE, { where }, ctx)).toBe(await db.query(ARTICLE).count({ where }));
  });
});
