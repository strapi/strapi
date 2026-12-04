import { sql } from 'drizzle-orm';

import { createMetadata } from '../../metadata';
import { metadataToSchema } from '../../schema/schema';
import { buildDrizzleTables } from '../tables';
import { buildDrizzleRelations, relationKey } from '../relations';
import { createSchemaSync } from '../sync';
import { createOrmConnection, type OrmConnection } from '../connection';
import type { Model } from '../../types';

const base = (uid: string, tableName: string, attributes: Record<string, unknown>): Model =>
  ({
    uid,
    tableName,
    singularName: uid.split('.').pop()!,
    attributes: { id: { type: 'increments' }, ...attributes },
  }) as Model;

const models: Model[] = [
  base('api::article.article', 'articles', {
    title: { type: 'string' },
    author: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::author.author',
      inversedBy: 'articles',
    },
    tags: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::tag.tag',
      inversedBy: 'articles',
    },
  }),
  base('api::author.author', 'authors', {
    name: { type: 'string' },
    articles: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::article.article',
      mappedBy: 'author',
    },
  }),
  base('api::tag.tag', 'tags', {
    name: { type: 'string' },
    articles: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::article.article',
      mappedBy: 'tags',
    },
  }),
];

describe('buildDrizzleRelations', () => {
  const metadata = createMetadata(models);
  const schema = metadataToSchema(metadata);
  const tables = buildDrizzleTables(schema, { dialect: 'sqlite' }) as Record<string, any>;
  const relations = buildDrizzleRelations(metadata, tables);

  let connection: OrmConnection;

  beforeAll(async () => {
    connection = await createOrmConnection({
      client: 'sqlite',
      connection: { filename: ':memory:' },
      relations,
    });

    const sync = createSchemaSync({ dialect: 'sqlite', allowDataLoss: false });
    for (const statement of await sync.plan(undefined, schema)) {
      await connection.db.run(sql.raw(statement));
    }

    await connection.transaction(async (tx) => {
      const [author] = await tx.insert(tables.authors).values({ name: 'Ann' }).returning();
      const [article] = await tx.insert(tables.articles).values({ title: 'Hello' }).returning();
      const tags = await tx
        .insert(tables.tags)
        .values([{ name: 'x' }, { name: 'y' }])
        .returning();

      await tx.insert(tables.articles_tags_lnk).values([
        { article_id: article.id, tag_id: tags[1].id, tag_ord: 1, article_ord: 1 },
        { article_id: article.id, tag_id: tags[0].id, tag_ord: 2, article_ord: 1 },
      ]);
      await tx
        .insert(tables.articles_author_lnk)
        .values({ article_id: article.id, author_id: author.id, article_ord: 1 });
    });
  });

  afterAll(async () => {
    await connection.close();
  });

  test('defines relations to join rows and from join rows to targets', () => {
    const keys = (table: string) => Object.keys((relations as any)[table].relations).sort();

    expect(keys('articles')).toEqual(['@author', '@tags']);
    expect(keys('articles_tags_lnk')).toEqual([
      '@article_id',
      '@article_id:articles',
      '@tag_id',
      '@tag_id:tags',
    ]);
  });

  test('populates a relation in the order of the join table', async () => {
    const [article] = await connection.db.query.articles.findMany({
      columns: { title: true },
      with: {
        [relationKey('tags')]: {
          orderBy: { tag_ord: 'asc' },
          columns: {},
          with: { [relationKey('tag_id:tags')]: { columns: { name: true } } },
        },
      },
    });

    expect(article[relationKey('tags')].map((row: any) => row['@tag_id:tags'].name)).toEqual([
      'y',
      'x',
    ]);
  });

  test('populates the inverse side of a relation', async () => {
    const [author] = await connection.db.query.authors.findMany({
      columns: { name: true },
      with: {
        [relationKey('articles')]: {
          columns: {},
          with: { [relationKey('article_id:articles')]: { columns: { title: true } } },
        },
      },
    });

    expect(author[relationKey('articles')]).toEqual([
      { '@article_id:articles': { title: 'Hello' } },
    ]);
  });
});
