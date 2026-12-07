import {
  ARTICLE,
  AUTHOR,
  CHAPTER,
  createLinkTestDb,
  FILE,
  NODE,
} from '../../../__tests__/link-test-db';
import type { Engine, LinkTestDb } from '../../../__tests__/link-test-db';
import type { ILink } from '../../../types';
import { createLinkQuery, filterValidRelationalAttributes } from '../link';

describe('link queries relation filters', () => {
  test('filter out non relation attributes', () => {
    const attributes = {
      id: { type: 'increments', columnName: 'id' },
      name: { type: 'string', required: true, columnName: 'name' },
      test: { type: 'string', columnName: 'test' },
      categories: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::category.category',
        joinTable: {
          name: 'components_basic_relations_categories_lnk',
          orderColumnName: 'category_ord',
        },
      },
    };

    expect(filterValidRelationalAttributes(attributes)).toEqual({
      categories: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::category.category',
        joinTable: {
          name: 'components_basic_relations_categories_lnk',
          orderColumnName: 'category_ord',
        },
      },
    });
  });

  test('filter out cmps tables from attributes', () => {
    const attributes = {
      id: { type: 'increments', columnName: 'id' },
      label: { type: 'string', default: 'toto', columnName: 'label' },
      start_date: { type: 'date', required: true, columnName: 'start_date' },
      end_date: { type: 'date', required: true, columnName: 'end_date' },
      media: {
        type: 'relation',
        relation: 'morphOne',
        target: 'plugin::upload.file',
        morphBy: 'related',
      },
      dish: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'default.dish',
        joinTable: {
          name: 'components_closingperiods_cmps',
          orderColumnName: 'order',
        },
      },
    };
    expect(filterValidRelationalAttributes(attributes)).toEqual({});
  });
});

describe.each<Engine>(['knex', 'drizzle'])('createLinkQuery (%s engine)', (engine) => {
  let t: LinkTestDb;

  beforeEach(async () => {
    t = await createLinkTestDb(engine);
  });

  afterEach(async () => {
    await t.destroy();
  });

  const collectLinks = async (
    uid: string,
    field?: string,
    options?: Parameters<typeof createLinkQuery>[2]
  ) => {
    const query = createLinkQuery(t.strapi, undefined, options)();
    const links: ILink[] = [];
    const generator = field ? query.generateAllForAttribute(uid, field) : query.generateAll(uid);

    for await (const link of generator) {
      links.push(link);
    }

    return links;
  };

  const seedChapters = async (linkRows: Record<string, unknown>[]) => {
    await t.insert('dt_chapters', [{ id: 1 }]);
    await t.insert('dt_nodes', [{ id: 2 }]);
    await t.insert('dt_chapters_nodes_lnk', linkRows);
  };

  test('exports join-table links when both referenced entities exist', async () => {
    await seedChapters([{ chapter_id: 1, node_id: 2, node_ord: 1, chapter_ord: 3 }]);

    expect(await collectLinks(CHAPTER)).toEqual([
      {
        kind: 'relation.basic',
        relation: 'manyToMany',
        left: { type: CHAPTER, ref: 1, field: 'nodes', pos: 1 },
        right: { type: NODE, ref: 2, field: 'chapters', pos: 3 },
      },
    ]);
  });

  test('does not export join-table links when the right referenced entity is missing', async () => {
    await seedChapters([{ chapter_id: 1, node_id: 99, node_ord: 1 }]);

    expect(await collectLinks(CHAPTER)).toEqual([]);
  });

  test('does not export join-table links when the left referenced entity is missing', async () => {
    await seedChapters([{ chapter_id: 98, node_id: 2, node_ord: 1 }]);

    expect(await collectLinks(CHAPTER)).toEqual([]);
  });

  test('reports orphaned join-table links with a single left-join query', async () => {
    await seedChapters([
      { chapter_id: 1, node_id: 2, node_ord: 1 },
      { chapter_id: 1, node_id: 99, node_ord: 2 },
      { chapter_id: 98, node_id: 2, node_ord: 3 },
    ]);
    const onOrphanedLink = jest.fn();

    const links = await collectLinks(CHAPTER, undefined, { onOrphanedLink });

    expect(links).toEqual([
      expect.objectContaining({
        left: expect.objectContaining({ ref: 1, pos: 1 }),
        right: expect.objectContaining({ ref: 2 }),
      }),
    ]);
    expect(onOrphanedLink).toHaveBeenCalledTimes(2);
    expect(onOrphanedLink).toHaveBeenCalledWith(
      expect.objectContaining({
        left: expect.objectContaining({ type: CHAPTER, ref: 1 }),
        right: expect.objectContaining({ type: NODE, ref: 99 }),
      })
    );
    expect(onOrphanedLink).toHaveBeenCalledWith(
      expect.objectContaining({
        left: expect.objectContaining({ type: CHAPTER, ref: 98 }),
        right: expect.objectContaining({ type: NODE, ref: 2 }),
      })
    );
  });

  test('exports joinColumn links and skips those whose target is missing', async () => {
    await t.insert('dt_authors', [{ id: 42 }]);
    await t.insert('dt_articles', [
      { id: 1, author_id: 42 },
      { id: 2, author_id: 43 },
      { id: 3, author_id: null },
    ]);

    expect(await collectLinks(ARTICLE, 'author')).toEqual([
      {
        kind: 'relation.basic',
        relation: 'manyToOne',
        left: { type: ARTICLE, ref: 1, field: 'author' },
        right: { type: AUTHOR, ref: 42 },
      },
    ]);
  });

  test('reports joinColumn links whose target is missing as orphaned', async () => {
    await t.insert('dt_authors', [{ id: 42 }]);
    await t.insert('dt_articles', [
      { id: 1, author_id: 42 },
      { id: 2, author_id: 43 },
      { id: 3, author_id: null },
    ]);
    const onOrphanedLink = jest.fn();

    const links = await collectLinks(ARTICLE, 'author', { onOrphanedLink });

    expect(links).toEqual([expect.objectContaining({ right: { type: AUTHOR, ref: 42 } })]);
    expect(onOrphanedLink).toHaveBeenCalledTimes(1);
    expect(onOrphanedLink).toHaveBeenCalledWith(
      expect.objectContaining({
        left: { type: ARTICLE, ref: 2, field: 'author' },
        right: { type: AUTHOR, ref: 43 },
      })
    );
  });

  test('exports joinColumn links using referencedColumn when it is not id', async () => {
    await t.insert('dt_articles', [
      { id: 1, document_id: 'doc-1' },
      { id: 2, document_id: 'doc-1' },
    ]);

    const links = await collectLinks(ARTICLE, 'localizations');

    expect(links).toEqual([
      {
        kind: 'relation.circular',
        relation: 'oneToMany',
        left: { type: ARTICLE, ref: 1, field: 'localizations' },
        right: { type: ARTICLE, ref: 'doc-1' },
      },
      {
        kind: 'relation.circular',
        relation: 'oneToMany',
        left: { type: ARTICLE, ref: 2, field: 'localizations' },
        right: { type: ARTICLE, ref: 'doc-1' },
      },
    ]);
  });

  test('does not duplicate joinColumn links when referencedColumn matches multiple rows', async () => {
    // A JOIN on document_id against the two matching rows would yield 4 rows. EXISTS must
    // preserve owner cardinality (exactly one result per owner row).
    await t.insert('dt_articles', [
      { id: 1, document_id: 'doc-1' },
      { id: 2, document_id: 'doc-1' },
    ]);
    const onOrphanedLink = jest.fn();

    const links = await collectLinks(ARTICLE, 'localizations', { onOrphanedLink });

    expect(links.map((link) => link.left.ref)).toEqual([1, 2]);
    expect(onOrphanedLink).not.toHaveBeenCalled();
  });

  test('exports morph join-table links and reports those whose target is missing', async () => {
    await t.insert('dt_files', [{ id: 1 }, { id: 2 }]);
    await t.insert('dt_articles', [{ id: 10 }]);
    await t.insert('dt_files_related_mph', [
      { file_id: 1, related_id: 10, related_type: ARTICLE, field: 'cover', order: 1 },
      { file_id: 1, related_id: 99, related_type: ARTICLE, field: 'cover', order: 2 },
      { file_id: 2, related_id: 5, related_type: 'component::removed.block', field: 'b', order: 1 },
    ]);
    const onOrphanedLink = jest.fn();

    const links = await collectLinks(FILE, undefined, { onOrphanedLink });

    expect(links).toEqual([
      {
        kind: 'relation.morph',
        relation: 'morphToMany',
        left: { type: FILE, ref: 1, field: 'related' },
        right: { type: ARTICLE, ref: 10, field: 'cover', pos: 1 },
      },
    ]);
    expect(onOrphanedLink).toHaveBeenCalledTimes(2);
    expect(onOrphanedLink).toHaveBeenCalledWith(
      expect.objectContaining({ right: expect.objectContaining({ type: ARTICLE, ref: 99 }) })
    );
    expect(onOrphanedLink).toHaveBeenCalledWith(
      expect.objectContaining({
        right: expect.objectContaining({ type: 'component::removed.block', ref: 5 }),
      })
    );
  });

  test('batch-checks morph targets instead of per-link existence queries', async () => {
    await t.insert('dt_files', [{ id: 1 }]);
    await t.insert('dt_articles', [{ id: 10 }, { id: 11 }]);
    await t.insert('dt_files_related_mph', [
      { file_id: 1, related_id: 10, related_type: ARTICLE, field: 'cover', order: 1 },
      { file_id: 1, related_id: 11, related_type: ARTICLE, field: 'cover', order: 2 },
      { file_id: 1, related_id: 12, related_type: ARTICLE, field: 'cover', order: 3 },
    ]);
    const query = jest.spyOn(t.db, 'query');

    const links = await collectLinks(FILE, undefined, { onOrphanedLink: jest.fn() });

    expect(links.map((link) => link.right.ref)).toEqual([10, 11]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(ARTICLE);
  });

  test('exports morph column links and reports those whose target is missing', async () => {
    await t.insert('dt_authors', [{ id: 7 }]);
    await t.insert('dt_articles', [
      { id: 1, target_id: 7, target_type: AUTHOR },
      { id: 2, target_id: 8, target_type: AUTHOR },
      { id: 3, target_id: null, target_type: AUTHOR },
    ]);
    const onOrphanedLink = jest.fn();

    const links = await collectLinks(ARTICLE, 'target', { onOrphanedLink });

    expect(links).toEqual([
      {
        kind: 'relation.morph',
        relation: 'morphToOne',
        left: { type: ARTICLE, ref: 1, field: 'target' },
        right: { type: AUTHOR, ref: 7 },
      },
    ]);
    expect(onOrphanedLink).toHaveBeenCalledTimes(1);
    expect(onOrphanedLink).toHaveBeenCalledWith(
      expect.objectContaining({ right: { type: AUTHOR, ref: 8 } })
    );
  });

  describe('insert', () => {
    const insertInTransaction = (links: ILink[]) =>
      t.db.transaction(async ({ trx }) => {
        const query = createLinkQuery(t.strapi, trx)();
        for (const link of links) {
          await query.insert(link);
        }
      });

    test('writes join-table, join column, morph join-table and morph column links', async () => {
      await t.insert('dt_chapters', [{ id: 1 }]);
      await t.insert('dt_nodes', [{ id: 2 }]);
      await t.insert('dt_authors', [{ id: 42 }]);
      await t.insert('dt_articles', [{ id: 10 }]);
      await t.insert('dt_files', [{ id: 5 }]);

      await insertInTransaction([
        {
          kind: 'relation.basic',
          relation: 'manyToMany',
          left: { type: CHAPTER, ref: 1, field: 'nodes', pos: 4 },
          right: { type: NODE, ref: 2, field: 'chapters' },
        },
        {
          kind: 'relation.basic',
          relation: 'manyToOne',
          left: { type: ARTICLE, ref: 10, field: 'author' },
          right: { type: AUTHOR, ref: 42 },
        },
        {
          kind: 'relation.morph',
          relation: 'morphToMany',
          left: { type: FILE, ref: 5, field: 'related' },
          right: { type: ARTICLE, ref: 10, field: 'cover', pos: 2 },
        },
        {
          kind: 'relation.morph',
          relation: 'morphToOne',
          left: { type: ARTICLE, ref: 10, field: 'target' },
          right: { type: AUTHOR, ref: 42 },
        },
      ]);

      expect(await t.rows('dt_chapters_nodes_lnk')).toEqual([
        { id: 1, chapter_id: 1, node_id: 2, node_ord: 4, chapter_ord: null },
      ]);
      expect(await t.rows('dt_articles')).toEqual([
        expect.objectContaining({ id: 10, author_id: 42, target_id: 42, target_type: AUTHOR }),
      ]);
      expect(await t.rows('dt_files_related_mph')).toEqual([
        { id: 1, file_id: 5, related_id: 10, related_type: ARTICLE, field: 'cover', order: 2 },
      ]);
    });

    test('rolls back with the transaction', async () => {
      await t.insert('dt_chapters', [{ id: 1 }]);
      await t.insert('dt_nodes', [{ id: 2 }]);

      await expect(
        t.db.transaction(async ({ trx }) => {
          await createLinkQuery(t.strapi, trx)().insert({
            kind: 'relation.basic',
            relation: 'manyToMany',
            left: { type: CHAPTER, ref: 1, field: 'nodes' },
            right: { type: NODE, ref: 2 },
          });
          throw new Error('abort');
        })
      ).rejects.toThrow('abort');

      expect(await t.rows('dt_chapters_nodes_lnk')).toEqual([]);
    });

    test('ignores attributes that do not exist', async () => {
      await expect(
        insertInTransaction([
          {
            kind: 'relation.basic',
            relation: 'manyToOne',
            left: { type: ARTICLE, ref: 10, field: 'stage' },
            right: { type: AUTHOR, ref: 42 },
          },
        ])
      ).resolves.toBeUndefined();
    });
  });
});
