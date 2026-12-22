import { createRelatedPermissions, type ReadRules } from '../related-permissions';

const shelfUid = 'api::shelf.shelf';
const bookUid = 'api::book.book';

const models: Record<string, any> = {
  [shelfUid]: {
    uid: shelfUid,
    modelType: 'contentType',
    attributes: {
      label: { type: 'string' },
      books: { type: 'relation', relation: 'oneToMany', target: bookUid },
      mainBook: { type: 'relation', relation: 'oneToOne', target: bookUid },
      items: { type: 'relation', relation: 'morphToMany' },
      owner: { type: 'relation', relation: 'manyToOne', target: 'admin::user' },
      localizations: {
        type: 'relation',
        relation: 'oneToMany',
        target: bookUid,
        visible: false,
      },
    },
    config: { attributes: {} },
  },
  [bookUid]: {
    uid: bookUid,
    modelType: 'contentType',
    attributes: {
      label: { type: 'string' },
      note: { type: 'string' },
      shelf: { type: 'relation', relation: 'manyToOne', target: shelfUid },
    },
  },
  'admin::user': {
    uid: 'admin::user',
    modelType: 'contentType',
    pluginOptions: { 'content-manager': { visible: false } },
    attributes: {
      firstname: { type: 'string' },
      email: { type: 'string' },
    },
  },
};

const pick = (data: any, fields: string[]) =>
  Object.fromEntries(Object.entries(data).filter(([key]) => fields.includes(key)));

const CONDITIONS = { createdBy: { id: 1 } };

type SetupOptions = {
  canReadBook?: boolean;
  canReadShelf?: boolean;
  bookConditions?: boolean;
  createdBookIds?: number[];
  splitBookRules?: boolean;
  creatorConditions?: unknown;
};

/**
 * The user can read the label of books (rule without conditions), and with `bookConditions`
 * also the note of the books they created (rule with conditions).
 */
const setup = ({
  canReadBook = true,
  canReadShelf = true,
  bookConditions = false,
  createdBookIds = [],
  splitBookRules = true,
  creatorConditions = CONDITIONS,
}: SetupOptions = {}) => {
  const isCreator = (entity: any) => entity?.createdBy?.id === 1;
  const sanitizeBookFilters = (fields: string[]) =>
    jest.fn(async (filters: any) =>
      typeof filters === 'object' ? pick(filters, [...fields, 'id', '$or', '$null']) : filters
    );

  const labelRule = {
    sanitizeFilters: sanitizeBookFilters(['label', 'shelf']),
    conditions: undefined,
  };
  const creatorRule = {
    sanitizeFilters: sanitizeBookFilters(['label', 'note', 'shelf']),
    conditions: creatorConditions,
  };

  const bookReadRules: jest.Mocked<ReadRules> = {
    cannotRead: jest.fn(() => !canReadBook),
    requiresEntity: jest.fn(async () => bookConditions),
    getConditionsQuery: jest.fn(async () => ({ select: ['id'], populate: { createdBy: {} } })),
    canRead: jest.fn((() => true) as ReadRules['canRead']),
    sanitizeFields: jest.fn(async (entry: any, conditionsEntity?: any) =>
      pick(
        entry,
        bookConditions && isCreator(conditionsEntity)
          ? ['id', 'documentId', 'label', 'note']
          : ['id', 'documentId', 'label']
      )
    ),
    sanitizeFilters: sanitizeBookFilters(
      bookConditions ? ['label', 'note', 'shelf'] : ['label', 'shelf']
    ),
    getRules: jest.fn(async () => {
      if (!splitBookRules) {
        return undefined;
      }

      return bookConditions ? [labelRule, creatorRule] : [labelRule];
    }),
    // Only the rule without conditions grants sorts, on the label and the shelf
    sanitizeSort: jest.fn(async (sort: any) =>
      JSON.stringify(sort).includes('note') ? undefined : sort
    ),
  };

  const shelfReadRules: jest.Mocked<ReadRules> = {
    cannotRead: jest.fn(() => !canReadShelf),
    requiresEntity: jest.fn(async () => false),
    getConditionsQuery: jest.fn(async () => ({ select: ['id'], populate: {} })),
    canRead: jest.fn((() => true) as ReadRules['canRead']),
    sanitizeFields: jest.fn(async (entry: any) => pick(entry, ['id', 'documentId', 'label'])),
    sanitizeFilters: jest.fn(async (filters: any) => filters),
    getRules: jest.fn(async () => []),
    sanitizeSort: jest.fn(async (sort: any) => sort),
  };

  const findMany = jest.fn(async ({ where }: any) =>
    where.id.$in.map((id: number) => ({
      id,
      createdBy: createdBookIds.includes(id) ? { id: 1 } : { id: 2 },
    }))
  );
  const transform = jest.fn((_uid: string, query: any) => ({
    select: query.fields,
    where: query.filters,
    populate: query.populate,
  }));

  const strapi = {
    getModel: jest.fn((uid: string) => models[uid]),
    db: { query: jest.fn(() => ({ findMany })) },
    get: jest.fn(() => ({ transform })),
  };

  const getReadRules = jest.fn((uid: string) => {
    if (uid === bookUid) {
      return bookReadRules;
    }

    if (uid === shelfUid) {
      return shelfReadRules;
    }

    throw new Error(`Unexpected read rules of ${uid}`);
  });

  const relatedPermissions = createRelatedPermissions({
    strapi: strapi as any,
    model: shelfUid,
    getReadRules,
  });

  return {
    relatedPermissions,
    bookReadRules,
    labelRule,
    creatorRule,
    findMany,
    transform,
    getReadRules,
  };
};

const book = { id: 1, documentId: 'book-1', label: 'Label', note: 'Note', updatedAt: 'date' };
const otherBook = { id: 2, documentId: 'book-2', label: 'Other', note: 'Note', updatedAt: 'date' };

describe('related permissions', () => {
  describe('sanitizeRelations', () => {
    test('sanitizes related entries with the read rules of their type', async () => {
      const { relatedPermissions, bookReadRules, getReadRules, findMany } = setup();

      const result = await relatedPermissions.sanitizeRelations({
        id: 1,
        label: 'Shelf',
        books: [book],
        mainBook: book,
      });

      expect(result).toEqual({
        id: 1,
        label: 'Shelf',
        // A readable entry keeps the fields identifying it, as an entry the user can't read does
        books: [{ id: 1, documentId: 'book-1', label: 'Label', updatedAt: 'date' }],
        mainBook: { id: 1, documentId: 'book-1', label: 'Label', updatedAt: 'date' },
      });
      expect(bookReadRules.sanitizeFields).toHaveBeenCalledWith(book, undefined);
      // Without conditions, no query is needed
      expect(findMany).not.toHaveBeenCalled();
      // The read rules of a related type are only created once
      expect(getReadRules).toHaveBeenCalledTimes(1);
    });

    test('sanitizes a list of entities', async () => {
      const { relatedPermissions } = setup();

      const result = await relatedPermissions.sanitizeRelations(
        Promise.resolve([{ id: 1, mainBook: book }])
      );

      expect(result).toEqual([
        { id: 1, mainBook: { id: 1, documentId: 'book-1', label: 'Label', updatedAt: 'date' } },
      ]);
    });

    test('keeps the identifying fields of related entries of a type the user cannot read', async () => {
      const { relatedPermissions, bookReadRules } = setup({ canReadBook: false });

      const result = await relatedPermissions.sanitizeRelations({ id: 1, books: [book] });

      expect(result).toEqual({
        id: 1,
        books: [{ id: 1, documentId: 'book-1', updatedAt: 'date' }],
      });
      expect(bookReadRules.sanitizeFields).not.toHaveBeenCalled();
    });

    test('keeps the content type of the polymorphic entries the user cannot read', async () => {
      const { relatedPermissions } = setup({ canReadBook: false });

      const result = await relatedPermissions.sanitizeRelations({
        id: 1,
        items: [{ ...book, __type: bookUid }],
      });

      expect(result).toEqual({
        id: 1,
        items: [{ id: 1, documentId: 'book-1', updatedAt: 'date', __type: bookUid }],
      });
    });

    test('sanitizes the non visible relations, such as localizations', async () => {
      const { relatedPermissions } = setup({ canReadBook: false });

      const result = await relatedPermissions.sanitizeRelations({
        id: 1,
        localizations: [{ ...book, locale: 'fr' }],
      });

      expect(result).toEqual({
        id: 1,
        localizations: [{ id: 1, documentId: 'book-1', updatedAt: 'date', locale: 'fr' }],
      });
    });

    test('checks the permission conditions of each related entry with the attributes they use', async () => {
      const { relatedPermissions, findMany, bookReadRules } = setup({
        bookConditions: true,
        createdBookIds: [1],
      });
      bookReadRules.canRead.mockImplementation((entity: any) => entity.id !== 3);

      const result = await relatedPermissions.sanitizeRelations({
        id: 1,
        books: [book, otherBook, { ...otherBook, id: 3, documentId: 'book-3' }],
      });

      expect(findMany).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledWith({
        select: ['id'],
        where: { id: { $in: [1, 2, 3] } },
        populate: { createdBy: {} },
      });
      expect(result).toEqual({
        id: 1,
        books: [
          // Created by the user: the fields of both rules
          { id: 1, documentId: 'book-1', label: 'Label', note: 'Note', updatedAt: 'date' },
          // Created by another user: the fields of the rule without conditions
          { id: 2, documentId: 'book-2', label: 'Other', updatedAt: 'date' },
          // Not readable
          { id: 3, documentId: 'book-3', updatedAt: 'date' },
        ],
      });
    });

    test('checks the related entries of all the entities with one query', async () => {
      const { relatedPermissions, findMany } = setup({ bookConditions: true });

      await Promise.all([
        relatedPermissions.sanitizeRelations({ id: 1, mainBook: book }),
        relatedPermissions.sanitizeRelations({ id: 2, mainBook: otherBook, books: [book] }),
      ]);

      expect(findMany).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { $in: [1, 2] } } })
      );
    });

    test('checks the related entries in batches of ids', async () => {
      const { relatedPermissions, findMany } = setup({ bookConditions: true });
      const books = Array.from({ length: 1200 }, (_, index) => ({ ...book, id: index + 1 }));

      await relatedPermissions.sanitizeRelations({ id: 1, books });

      expect(findMany).toHaveBeenCalledTimes(3);
      findMany.mock.calls.forEach(([{ where }]: any) => {
        expect(where.id.$in.length).toBeLessThanOrEqual(500);
      });
    });

    test('keeps only the identifying fields of a related entry that is not found', async () => {
      const { relatedPermissions, findMany, bookReadRules } = setup({ bookConditions: true });
      findMany.mockResolvedValueOnce([]);

      const result = await relatedPermissions.sanitizeRelations({ id: 1, mainBook: book });

      expect(result).toEqual({
        id: 1,
        mainBook: { id: 1, documentId: 'book-1', updatedAt: 'date' },
      });
      expect(bookReadRules.canRead).not.toHaveBeenCalled();
      expect(bookReadRules.sanitizeFields).not.toHaveBeenCalled();
    });

    test('keeps only the identifying fields of a related entry without id', async () => {
      const { relatedPermissions, findMany, bookReadRules } = setup({ bookConditions: true });
      const { id: _id, ...bookWithoutId } = book;

      const result = await relatedPermissions.sanitizeRelations({ id: 1, books: [bookWithoutId] });

      expect(result).toEqual({
        id: 1,
        books: [{ documentId: 'book-1', updatedAt: 'date' }],
      });
      expect(findMany).not.toHaveBeenCalled();
      expect(bookReadRules.sanitizeFields).not.toHaveBeenCalled();
    });

    test('keeps relation counts and relations to types not displayed in the content manager', async () => {
      const { relatedPermissions, getReadRules } = setup({ canReadBook: false });
      const owner = { id: 3, firstname: 'Owner', email: 'owner@strapi.io' };

      const result = await relatedPermissions.sanitizeRelations({
        id: 1,
        books: { count: 2 },
        owner,
      });

      expect(result).toEqual({ id: 1, books: { count: 2 }, owner });
      expect(getReadRules).not.toHaveBeenCalled();
    });
  });

  describe('sanitizeRelationQuery', () => {
    test('keeps a query without filters and sort as it is', async () => {
      const { relatedPermissions } = setup();
      const query = { page: '1' };

      await expect(relatedPermissions.sanitizeRelationQuery(query)).resolves.toBe(query);
    });

    test('removes the relation filters of a type the user cannot read', async () => {
      const { relatedPermissions } = setup({ canReadBook: false });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { label: 'Shelf', books: { note: { $eq: 'Note' } } },
      });

      expect(result).toEqual({ filters: { label: 'Shelf' } });
    });

    test('keeps the relation filters on the identity of the entries of a type the user cannot read', async () => {
      const { relatedPermissions } = setup({ canReadBook: false });
      const filters = {
        $and: [
          { books: { id: { $eq: 1 } } },
          { mainBook: { documentId: { $in: ['book-1'] } } },
          { books: { $null: true } },
          { $not: { mainBook: { $notNull: true } } },
          { books: { $or: [{ id: 1 }, { documentId: 'book-2' }] } },
        ],
      };

      const result = await relatedPermissions.sanitizeRelationQuery({ filters });

      expect(result).toEqual({ filters });
    });

    test('sanitizes relation filters with the read rules of the related type', async () => {
      const { relatedPermissions, bookReadRules } = setup();

      const result = await relatedPermissions.sanitizeRelationQuery(
        Promise.resolve({
          filters: {
            $and: [
              { books: { label: { $eq: 'Label' }, note: { $eq: 'Note' } } },
              { mainBook: { note: { $eq: 'Note' } } },
            ],
          },
        })
      );

      expect(result).toEqual({
        filters: { $and: [{ books: { label: { $eq: 'Label' } } }] },
      });
      expect(bookReadRules.sanitizeFilters).toHaveBeenCalledWith({
        label: { $eq: 'Label' },
        note: { $eq: 'Note' },
      });
    });

    test('builds the relation filters from each read rule, restricted to the entries it applies to', async () => {
      const { relatedPermissions, creatorRule } = setup({ bookConditions: true });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: {
          label: 'Shelf',
          $or: [{ books: { note: { $eq: 'Note' } } }, { mainBook: { label: { $eq: 'Label' } } }],
        },
      });

      expect(result).toEqual({
        filters: {
          label: 'Shelf',
          $or: [
            // Only the rule with conditions grants the note
            { books: { $and: [{ note: { $eq: 'Note' } }, CONDITIONS] } },
            // The rule without conditions grants the label on every entry
            { mainBook: { label: { $eq: 'Label' } } },
          ],
        },
      });
      // The conditions are added after the filters are sanitized
      expect(creatorRule.sanitizeFilters).not.toHaveBeenCalledWith(
        expect.objectContaining({ $and: expect.anything() })
      );
    });

    test('applies a relation filter only with the rules that grant all its fields', async () => {
      const { relatedPermissions } = setup({ bookConditions: true });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { mainBook: { label: { $eq: 'Label' }, note: { $eq: 'Wrong guess' } } },
      });

      // The label alone (from the rule without conditions) would match the entry
      expect(result).toEqual({
        filters: {
          mainBook: {
            $and: [{ label: { $eq: 'Label' }, note: { $eq: 'Wrong guess' } }, CONDITIONS],
          },
        },
      });
    });

    test('removes the relation filters with conditions when the rules cannot be applied one by one', async () => {
      const { relatedPermissions } = setup({ bookConditions: true, splitBookRules: false });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { label: 'Shelf', mainBook: { note: { $eq: 'Note' } } },
      });

      expect(result).toEqual({ filters: { label: 'Shelf' } });
    });

    test('keeps the read conditions as they are, even on relations the user cannot read', async () => {
      const shelfConditions = { shelf: { label: { $eq: 'Private' } } };
      const { relatedPermissions } = setup({
        bookConditions: true,
        canReadShelf: false,
        creatorConditions: shelfConditions,
      });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { mainBook: { note: { $eq: 'Note' } } },
      });

      // Going through the conditions again would remove the relation to shelves from them
      expect(result).toEqual({
        filters: { mainBook: { $and: [{ note: { $eq: 'Note' } }, shelfConditions] } },
      });
    });

    test('does not replace a filter value sent as a placeholder', async () => {
      const { relatedPermissions } = setup({ bookConditions: true });
      const forged = '__strapi_related_filter__0';

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: {
          $and: [{ label: forged }, { $not: { label: { $eq: forged } } }],
          mainBook: { note: { $eq: 'Note' } },
        },
      });

      expect(result).toEqual({
        filters: {
          $and: [{ label: forged }, { $not: { label: { $eq: forged } } }],
          mainBook: { $and: [{ note: { $eq: 'Note' } }, CONDITIONS] },
        },
      });
    });

    test('sanitizes the nested relation filters with the read rules of their type', async () => {
      const { relatedPermissions } = setup({ bookConditions: true, canReadShelf: false });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { mainBook: { note: { $eq: 'Note' }, shelf: { label: { $eq: 'Shelf' } } } },
      });

      // The relation from books to shelves is removed: the user can't read shelves
      expect(result).toEqual({
        filters: { mainBook: { $and: [{ note: { $eq: 'Note' } }, CONDITIONS] } },
      });
    });

    test('removes the relation filters under $not that only rules with conditions grant', async () => {
      const { relatedPermissions } = setup({ bookConditions: true });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: {
          label: 'Shelf',
          $not: { mainBook: { note: { $eq: 'Note' } } },
          $and: [{ $not: { books: { note: { $eq: 'Note' } } } }],
        },
      });

      expect(result).toEqual({ filters: { label: 'Shelf' } });
    });

    test('keeps the relation filters under $not that the rule without conditions grants', async () => {
      const { relatedPermissions } = setup({ bookConditions: true });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { $not: { mainBook: { label: { $eq: 'Label' } } } },
      });

      expect(result).toEqual({ filters: { $not: { mainBook: { label: { $eq: 'Label' } } } } });
    });

    test('keeps the relation filters under $not when the related type has no conditions', async () => {
      const { relatedPermissions } = setup();

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { $not: { mainBook: { label: { $eq: 'Label' } } } },
      });

      expect(result).toEqual({ filters: { $not: { mainBook: { label: { $eq: 'Label' } } } } });
    });

    test('keeps the relation filters on the relation id as they are', async () => {
      const { relatedPermissions } = setup({ bookConditions: true });

      const result = await relatedPermissions.sanitizeRelationQuery({
        filters: { books: { $null: true }, mainBook: 1 },
      });

      expect(result).toEqual({ filters: { books: { $null: true }, mainBook: 1 } });
    });

    test('sanitizes the relation sorts with the read rules of the related type', async () => {
      const { relatedPermissions } = setup({ bookConditions: true });

      const result = await relatedPermissions.sanitizeRelationQuery({
        sort: ['label:asc', 'mainBook.note:asc', 'mainBook.label:asc'],
      });

      expect(result).toEqual({ sort: ['label:asc', 'mainBook.label:asc'] });
    });

    test('removes the relation sorts left without field by a nested relation the user cannot read', async () => {
      const { relatedPermissions } = setup({ canReadShelf: false });

      const result = await relatedPermissions.sanitizeRelationQuery({
        sort: ['label:asc', 'mainBook.shelf.label:asc'],
      });
      const objectResult = await relatedPermissions.sanitizeRelationQuery({
        sort: { mainBook: { shelf: { label: 'asc' } }, label: 'desc' },
      });

      expect(result).toEqual({ sort: ['label:asc'] });
      expect(objectResult).toEqual({ sort: { label: 'desc' } });
    });

    test('removes the relation sorts of a type the user cannot read', async () => {
      const { relatedPermissions } = setup({ canReadBook: false });

      const result = await relatedPermissions.sanitizeRelationQuery({
        sort: { mainBook: { label: 'asc' }, label: 'desc' },
      });

      expect(result).toEqual({ sort: { label: 'desc' } });
    });
  });
});
