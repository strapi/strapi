import knex from 'knex';
import type { Knex } from 'knex';
import { createEntityManager } from '..';
import { createMetadata } from '../../metadata';
import { createScopeRegistry } from '../../query/scopes';
import { metadataToSchema } from '../../schema/schema';
import type { Database } from '../..';
import type { Model } from '../../types';

const ARTICLE_UID = 'api::article.article';
const CATEGORY_UID = 'api::category.category';
const TAG_UID = 'api::tag.tag';
const FILE_UID = 'plugin::upload.file';

const models = [
  {
    uid: CATEGORY_UID,
    singularName: 'category',
    pluralName: 'categories',
    tableName: 'categories',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
    },
  },
  {
    uid: TAG_UID,
    singularName: 'tag',
    pluralName: 'tags',
    tableName: 'tags',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
    },
  },
  {
    uid: FILE_UID,
    singularName: 'file',
    pluralName: 'files',
    tableName: 'files',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
      related: { type: 'relation', relation: 'morphToMany' },
    },
  },
  {
    uid: ARTICLE_UID,
    singularName: 'article',
    pluralName: 'articles',
    tableName: 'articles',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      category: { type: 'relation', relation: 'manyToOne', target: CATEGORY_UID },
      tags: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
      targets: { type: 'relation', relation: 'morphToMany' },
      editor: {
        type: 'relation',
        relation: 'oneToOne',
        target: CATEGORY_UID,
        useJoinTable: false,
      },
      cover: { type: 'relation', relation: 'morphOne', target: FILE_UID, morphBy: 'related' },
      gallery: { type: 'relation', relation: 'morphMany', target: FILE_UID, morphBy: 'related' },
    },
  },
];

const setup = async (connection: Knex) => {
  const metadata = createMetadata(models as unknown as Model[]);

  for (const table of metadataToSchema(metadata).tables) {
    await connection.schema.createTable(table.name, (t) => {
      for (const { type, name } of table.columns) {
        t[type as 'increments' | 'string' | 'integer' | 'double'](name);
      }
    });
  }

  await connection('categories').insert([{ name: 'News' }, { name: 'Sport' }]);
  await connection('tags').insert([{ name: 'red' }, { name: 'blue' }, { name: 'green' }]);
  await connection('articles').insert([{ title: 'A1', editor_id: 2 }, { title: 'A2' }]);
  await connection('articles_category_lnk').insert([{ article_id: 1, category_id: 1 }]);
  await connection('articles_tags_lnk').insert([
    { article_id: 1, tag_id: 1, tag_ord: 1 },
    { article_id: 1, tag_id: 2, tag_ord: 2 },
    { article_id: 1, tag_id: 3, tag_ord: 3 },
  ]);
  await connection('articles_targets_mph').insert([
    { article_id: 1, targets_id: 2, targets_type: CATEGORY_UID, field: 'targets', order: 1 },
    { article_id: 1, targets_id: 1, targets_type: TAG_UID, field: 'targets', order: 2 },
  ]);
  await connection('files').insert([{ name: 'a.png' }, { name: 'b.png' }]);
  // Morph rows have no foreign key on the entry id, so rows for the deleted entry 99 stay
  await connection('files_related_mph').insert([
    { file_id: 1, related_id: 1, related_type: ARTICLE_UID, field: 'cover', order: 1 },
    { file_id: 1, related_id: 99, related_type: ARTICLE_UID, field: 'cover', order: 1 },
    { file_id: 2, related_id: 99, related_type: ARTICLE_UID, field: 'gallery', order: 1 },
  ]);

  const db = {
    connection,
    metadata,
    config: { settings: {} },
    unstable_scopes: createScopeRegistry(),
    getConnection: (table?: string) => (table ? connection(table) : connection),
    dialect: {
      client: 'sqlite',
      useReturning: () => false,
      transformErrors(e: Error) {
        throw e;
      },
    },
    lifecycles: {
      run: jest.fn(async () => new Map()),
      hasSubscribers: jest.fn(() => false),
    },
  } as unknown as Database;

  db.entityManager = createEntityManager(db);
  return db;
};

describe('entityManager.load', () => {
  let connection: Knex;
  let db: Database;

  beforeEach(async () => {
    connection = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    db = await setup(connection);
  });

  afterEach(async () => {
    await connection.destroy();
  });

  const load = (...args: [unknown, unknown, unknown?]) =>
    db.entityManager.load(ARTICLE_UID, ...(args as [any, any, any]));

  it('loads a to-one relation', async () => {
    expect(await load({ id: 1 }, 'category')).toEqual({ id: 1, name: 'News' });
    expect(await load({ id: 2 }, 'category')).toBeNull();
  });

  it('loads a to-many relation in order', async () => {
    const tags = await load({ id: 1 }, 'tags');
    expect(tags.map((tag: any) => tag.name)).toEqual(['red', 'blue', 'green']);
    expect(await load({ id: 2 }, 'tags')).toEqual([]);
  });

  it('loads a morph to-many relation', async () => {
    const targets = await load({ id: 1 }, 'targets');
    expect(targets).toEqual([
      { id: 2, name: 'Sport', __type: CATEGORY_UID },
      { id: 1, name: 'red', __type: TAG_UID },
    ]);
  });

  it('loads several fields', async () => {
    const entry = await load({ id: 1 }, ['category', 'tags']);
    expect(Object.keys(entry).sort()).toEqual(['category', 'tags']);
    expect(entry.category).toEqual({ id: 1, name: 'News' });
    expect(entry.tags).toHaveLength(3);
  });

  it('passes the populate options to the relation', async () => {
    expect(await load({ id: 1 }, 'tags', { count: true })).toEqual({ count: 3 });

    const page = await load({ id: 1 }, 'tags', {
      select: ['name'],
      where: { name: { $ne: 'blue' } },
      orderBy: { name: 'asc' },
      limit: 1,
    });
    expect(page).toEqual([{ id: 3, name: 'green' }]);
  });

  it('accepts an id given as a string', async () => {
    expect(await load({ id: '1' }, 'category')).toEqual({ id: 1, name: 'News' });
    expect(await load({ id: '1' }, 'tags')).toHaveLength(3);
  });

  it('matches an id string that is not in canonical form', async () => {
    expect(await load({ id: '01' }, 'category')).toEqual({ id: 1, name: 'News' });
    expect(await load({ id: '01' }, 'tags')).toHaveLength(3);
  });

  it('returns null for a null id and throws for an undefined id', async () => {
    expect(await load({ id: null }, 'tags')).toBeNull();
    await expect(load({}, 'tags')).rejects.toThrow();
  });

  const countQueries = async (fn: () => Promise<unknown>) => {
    let count = 0;
    const listener = () => {
      count += 1;
    };
    connection.on('query', listener);
    await fn();
    connection.off('query', listener);
    return count;
  };

  it('sends only the relation query when the id is known', async () => {
    expect(await countQueries(() => load({ id: 1 }, 'tags'))).toBe(1);
    expect(await countQueries(() => load({ id: '1' }, 'category'))).toBe(1);
    expect(await countQueries(() => load({ id: 1 }, 'targets'))).toBe(3);
    expect(await countQueries(() => load({ id: 1 }, ['category', 'tags']))).toBe(2);
  });

  it('selects the entry when the id is not a plain number', async () => {
    expect(await countQueries(() => load({ id: '01' }, 'tags'))).toBe(2);
    expect(await countQueries(() => load({ id: null }, 'tags'))).toBe(1);
  });

  it('runs the findOne lifecycles when something subscribes to them', async () => {
    (db.lifecycles.hasSubscribers as jest.Mock).mockImplementation(
      (action) => action === 'afterFindOne'
    );

    expect(await countQueries(() => load({ id: 1 }, 'tags'))).toBe(2);
    const actions = (db.lifecycles.run as jest.Mock).mock.calls.map(([action]) => action);
    expect(actions).toEqual(['beforeFindOne', 'afterFindOne']);
  });

  it('does not run the findOne lifecycles when nothing subscribes to them', async () => {
    await load({ id: 1 }, 'tags');
    expect(db.lifecycles.run).not.toHaveBeenCalled();
  });

  it('runs the findOne lifecycles when only beforeFindOne has a subscriber', async () => {
    (db.lifecycles.hasSubscribers as jest.Mock).mockImplementation(
      (action) => action === 'beforeFindOne'
    );
    expect(await countQueries(() => load({ id: 1 }, 'tags'))).toBe(2);
  });

  it('selects the entry for a relation stored in a column of the entry', async () => {
    expect(await countQueries(() => load({ id: 1 }, 'editor'))).toBe(2);
    expect(await load({ id: 1 }, 'editor')).toEqual({ id: 2, name: 'Sport' });
    expect(await countQueries(() => load({ id: 1 }, ['editor', 'tags']))).toBe(3);
  });

  it('selects the entry when a scope is registered', async () => {
    db.unstable_scopes.register({ where: () => null });
    expect(await countQueries(() => load({ id: 1 }, 'tags'))).toBe(2);
  });

  it('returns null when the entry does not exist', async () => {
    expect(await load({ id: 99 }, 'category')).toBeNull();
    expect(await load({ id: 99 }, 'tags')).toBeNull();
    expect(await load({ id: 99 }, 'tags', { count: true })).toBeNull();
    expect(await load({ id: 99 }, ['category', 'tags'])).toBeNull();
  });

  it('returns empty relations when the entry exists', async () => {
    expect(await load({ id: 2 }, 'tags', { count: true })).toEqual({ count: 0 });
    expect(await load({ id: 2 }, ['category', 'tags'])).toEqual({ category: null, tags: [] });
  });

  it('checks that the entry exists only when every relation is empty', async () => {
    expect(await countQueries(() => load({ id: 2 }, 'tags'))).toBe(2);
    expect(await countQueries(() => load({ id: 99 }, ['category', 'tags']))).toBe(3);
    expect(await countQueries(() => load({ id: 1 }, ['category', 'tags']))).toBe(2);
    expect(await countQueries(() => load({ id: 1 }, 'tags', { count: true }))).toBe(1);
  });

  it('returns null when the entry does not exist and the entry is selected', async () => {
    (db.lifecycles.hasSubscribers as jest.Mock).mockReturnValue(true);
    expect(await load({ id: 99 }, 'tags')).toBeNull();
    expect(await load({ id: 99 }, ['category', 'tags'])).toBeNull();
  });

  it('throws for a field that is not a relation', async () => {
    await expect(load({ id: 1 }, 'title')).rejects.toThrow(
      'Invalid load. Expected title to be a relational attribute'
    );
  });

  it('returns null for an entry that does not exist but has orphan morph rows', async () => {
    expect(await load({ id: 99 }, 'cover')).toBeNull();
    expect(await load({ id: 99 }, 'gallery')).toBeNull();
    expect(await load({ id: 99 }, 'gallery', { count: true })).toBeNull();
    expect(await load({ id: 99 }, ['cover', 'tags'])).toBeNull();
  });

  it('checks that the entry exists when a morphOne or morphMany relation is loaded', async () => {
    expect(await load({ id: 1 }, 'cover')).toMatchObject({ id: 1, name: 'a.png' });
    expect(await countQueries(() => load({ id: 1 }, 'cover'))).toBe(2);
  });
});
