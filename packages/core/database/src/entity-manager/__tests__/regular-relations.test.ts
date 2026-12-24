import { cleanOrderColumns } from '../regular-relations';

describe('cleanOrderColumns', () => {
  beforeEach(() => {
    (global as any).strapi = {
      db: {
        dialect: {
          client: 'mysql',
        },
      },
    };
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const attribute = {
    relation: 'manyToMany',
    inversedBy: 'documents',
    joinTable: {
      name: 'documents_categories_lnk',
      joinColumn: { name: 'document_id', referencedTable: 'documents' },
      inverseJoinColumn: { name: 'category_id', referencedTable: 'categories' },
      orderColumnName: 'document_order',
      inverseOrderColumnName: 'category_order',
    },
  } as any;

  const trx = { isTransaction: true } as any;

  const createDb = ({ selectResult }: { selectResult: any[] }) => {
    const rawTransacting = jest.fn().mockResolvedValue(undefined);
    const raw = jest.fn().mockReturnValue({ transacting: rawTransacting });
    const getConnection = jest.fn().mockReturnValue({ raw });

    const callOrder: string[] = [];
    const query: any = {
      select: jest.fn(() => {
        callOrder.push('select');
        return query;
      }),
      where: jest.fn(() => {
        callOrder.push('where');
        return query;
      }),
      orderBy: jest.fn(() => {
        callOrder.push('orderBy');
        return query;
      }),
      forUpdate: jest.fn(() => {
        callOrder.push('forUpdate');
        return query;
      }),
      transacting: jest.fn(() => {
        callOrder.push('transacting');
        return Promise.resolve(selectResult);
      }),
    };

    const connection = jest.fn().mockReturnValue(query);

    const db = {
      connection,
      getConnection,
    };

    return { db, connection, query, getConnection, raw, rawTransacting, callOrder };
  };

  describe('order column (mysql)', () => {
    it('locks the join rows FOR UPDATE in primary-key order inside the given transaction', async () => {
      const { db, query, rawTransacting, callOrder } = createDb({
        selectResult: [{ id: 10, document_order: 1 }],
      });

      await cleanOrderColumns({ attribute, db: db as any, id: 1, transaction: trx });

      expect(query.select).toHaveBeenCalledWith('id', 'document_order');
      expect(query.where).toHaveBeenCalledWith('document_id', 1);
      expect(query.orderBy).toHaveBeenCalledTimes(1);
      expect(query.orderBy).toHaveBeenCalledWith('id');
      expect(query.forUpdate).toHaveBeenCalledTimes(1);
      expect(query.transacting).toHaveBeenCalledWith(trx);
      expect(callOrder).toEqual(['select', 'where', 'orderBy', 'forUpdate', 'transacting']);

      expect(rawTransacting).toHaveBeenCalledWith(trx);
    });

    it('issues a single-table UPDATE ... CASE ranked by order then id', async () => {
      const { db, getConnection, raw } = createDb({
        // returned in primary-key order, as selected
        selectResult: [
          { id: 10, document_order: 2 },
          { id: 20, document_order: 3 },
          { id: 30, document_order: 1 },
          { id: 40, document_order: 2 },
        ],
      });

      await cleanOrderColumns({ attribute, db: db as any, id: 1 });

      expect(getConnection).toHaveBeenCalled();
      expect(raw).toHaveBeenCalledTimes(1);
      const [sql, bindings] = raw.mock.calls[0];

      // Single target table only: statement never references the join table twice.
      expect(sql).not.toMatch(/,\s*\(/);
      expect(sql).not.toMatch(/\bAS b\b/);
      expect(sql).toMatch(
        /^UPDATE \?\? SET \?\? = CASE id (WHEN \? THEN \? ){4}END WHERE id IN \(\?, \?, \?, \?\)$/
      );

      expect(bindings).toEqual([
        'documents_categories_lnk',
        'document_order',
        30,
        1,
        10,
        2,
        40,
        3,
        20,
        4,
        30,
        10,
        40,
        20,
      ]);
    });

    it('ranks NULL order values first, like MySQL', async () => {
      const { db, raw } = createDb({
        selectResult: [
          { id: 1, document_order: 1 },
          { id: 2, document_order: null },
          { id: 3, document_order: 0.5 },
          { id: 4, document_order: null },
        ],
      });

      await cleanOrderColumns({ attribute, db: db as any, id: 1 });

      const [, bindings] = raw.mock.calls[0];
      expect(bindings.slice(2, 10)).toEqual([2, 1, 4, 2, 3, 3, 1, 4]);
    });

    it('splits the UPDATE into bounded chunks', async () => {
      const total = 501;
      const selectResult = Array.from({ length: total }, (_, index) => ({
        id: index + 1,
        document_order: index + 1,
      }));
      const { db, raw } = createDb({ selectResult });

      await cleanOrderColumns({ attribute, db: db as any, id: 1 });

      expect(raw).toHaveBeenCalledTimes(2);

      const [firstSql, firstBindings] = raw.mock.calls[0];
      const [secondSql, secondBindings] = raw.mock.calls[1];

      // 2 identifiers + 3 bindings per row
      expect(firstBindings).toHaveLength(2 + 500 * 3);
      expect(firstSql.match(/WHEN \? THEN \?/g)).toHaveLength(500);
      expect(firstBindings.slice(2, 4)).toEqual([1, 1]);
      expect(firstBindings.slice(1000, 1002)).toEqual([500, 500]);

      expect(secondBindings).toEqual(['documents_categories_lnk', 'document_order', 501, 501, 501]);
      expect(secondSql).toBe('UPDATE ?? SET ?? = CASE id WHEN ? THEN ? END WHERE id IN (?)');
    });

    it('does not issue an UPDATE when there are no rows to reorder', async () => {
      const { db, getConnection } = createDb({ selectResult: [] });

      await cleanOrderColumns({ attribute, db: db as any, id: 1 });

      expect(getConnection).not.toHaveBeenCalled();
    });
  });

  describe('inverse order column (mysql)', () => {
    it('locks the join rows FOR UPDATE in primary-key order inside the given transaction', async () => {
      const { db, query, rawTransacting, callOrder } = createDb({
        selectResult: [{ id: 1, category_id: 100, category_order: 1 }],
      });

      await cleanOrderColumns({
        attribute,
        db: db as any,
        inverseRelIds: [100],
        transaction: trx,
      });

      expect(query.select).toHaveBeenCalledWith('id', 'category_id', 'category_order');
      expect(query.where).toHaveBeenCalledWith('category_id', 'in', [100]);
      expect(query.orderBy).toHaveBeenCalledTimes(1);
      expect(query.orderBy).toHaveBeenCalledWith('id');
      expect(query.forUpdate).toHaveBeenCalledTimes(1);
      expect(query.transacting).toHaveBeenCalledWith(trx);
      expect(callOrder).toEqual(['select', 'where', 'orderBy', 'forUpdate', 'transacting']);

      expect(rawTransacting).toHaveBeenCalledWith(trx);
    });

    it('ranks per partition (per inverseJoinColumn value) by order then id', async () => {
      const { db, raw } = createDb({
        selectResult: [
          { id: 1, category_id: 100, category_order: 2 },
          { id: 2, category_id: 100, category_order: 1 },
          { id: 3, category_id: 200, category_order: 5 },
          { id: 4, category_id: 100, category_order: 2 },
        ],
      });

      await cleanOrderColumns({ attribute, db: db as any, inverseRelIds: [100, 200] });

      const [sql, bindings] = raw.mock.calls[0];

      expect(sql).not.toMatch(/,\s*\(/);
      expect(sql).not.toMatch(/\bAS b\b/);

      expect(bindings).toEqual([
        'documents_categories_lnk',
        'category_order',
        2,
        1,
        1,
        2,
        4,
        3,
        3,
        1,
        2,
        1,
        4,
        3,
      ]);
    });

    it('ranks NULL order values first within a partition', async () => {
      const { db, raw } = createDb({
        selectResult: [
          { id: 1, category_id: 100, category_order: 1 },
          { id: 2, category_id: 100, category_order: null },
          { id: 3, category_id: 200, category_order: 3 },
          { id: 4, category_id: 200, category_order: null },
        ],
      });

      await cleanOrderColumns({ attribute, db: db as any, inverseRelIds: [100, 200] });

      const [, bindings] = raw.mock.calls[0];
      expect(bindings.slice(2, 10)).toEqual([2, 1, 1, 2, 4, 1, 3, 2]);
    });

    it('splits the UPDATE into bounded chunks', async () => {
      const selectResult = Array.from({ length: 501 }, (_, index) => ({
        id: index + 1,
        category_id: 100,
        category_order: index + 1,
      }));
      const { db, raw } = createDb({ selectResult });

      await cleanOrderColumns({ attribute, db: db as any, inverseRelIds: [100] });

      expect(raw).toHaveBeenCalledTimes(2);
      expect(raw.mock.calls[0][1]).toHaveLength(2 + 500 * 3);
      // ranking continues across chunks within the same partition
      expect(raw.mock.calls[1][1]).toEqual([
        'documents_categories_lnk',
        'category_order',
        501,
        501,
        501,
      ]);
    });
  });
});
