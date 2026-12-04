import { sql } from '@strapi/database';
import { errors } from '@strapi/utils';

import storeUtils from '../../../services/utils/store';
import { ENABLED_CACHE_TTL_MS, POSITION_ATTRIBUTE } from '../../constants';
import { createCustomOrderService } from '../custom-order';
import { createDocumentMiddleware } from '../document-middleware';
import { computeMove, type MovePlan } from '../utils';

jest.mock('../../../services/utils/store', () => ({
  __esModule: true,
  default: { getAllConfigurations: jest.fn(async () => []) },
}));

jest.mock('../document-middleware', () => ({
  createDocumentMiddleware: jest.fn(() => 'document-middleware'),
}));

jest.mock('../utils', () => ({
  ...jest.requireActual('../utils'),
  computeMove: jest.fn(),
}));

const ARTICLE_UID = 'api::article.article';
const PAGE_UID = 'api::page.page';
const SINGLE_UID = 'api::homepage.homepage';

const getAllConfigurations = jest.mocked(storeUtils.getAllConfigurations);

const CORE_STORE_UID = 'strapi::core-store';

/** Queries taking the lock on the order of the articles */
const LOCK_CALLS = [
  ['select', ['id']],
  ['where', { key: `plugin_content_manager_configuration_content_types::${ARTICLE_UID}` }],
  ['forUpdate'],
  ['first'],
];

/** Query checking whether some rows have no position */
const MISSING_CHECK_CALLS = [
  ['select', ['id']],
  ['where', { [POSITION_ATTRIBUTE]: { $null: true } }],
  ['first'],
];

type SQL = ReturnType<typeof sql>;

/**
 * Sub queries reading, for the updated row, a value of its document from an aggregated derived
 * table (the updated table can't be read directly in its own update on MySQL)
 */
const POSITION_OF_DOCUMENT = `select \`x\`.\`p\` from (select \`document_id\` as \`d\`, max(\`${POSITION_ATTRIBUTE}\`) as \`p\` from \`articles\` where \`${POSITION_ATTRIBUTE}\` is not null group by \`document_id\`) as \`x\` where \`x\`.\`d\` = \`articles\`.\`document_id\``;
const FIRST_ROW_ID_OF_DOCUMENT =
  'select `x`.`m` from (select `document_id` as `d`, min(`id`) as `m` from `articles` group by `document_id`) as `x` where `x`.`d` = `articles`.`document_id`';

const flushPromises = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/**
 * Mocks `strapi.db.queryBuilder`: every call returns a new chain that records the methods
 * called on it, and `execute` answers with the next queued result.
 */
const createQueryBuilder = () => {
  const execute = jest.fn();
  const builders: Array<{ uid: string; calls: unknown[][] }> = [];

  const queryBuilder = jest.fn((uid: string) => {
    const calls: unknown[][] = [];
    const chain: Record<string, jest.Mock> = {};

    ['select', 'where', 'first', 'min', 'update', 'increment', 'decrement', 'forUpdate'].forEach(
      (method) => {
        chain[method] = jest.fn((...args: unknown[]) => {
          calls.push([method, ...args]);
          return chain;
        });
      }
    );
    chain.execute = execute;

    builders.push({ uid, calls });

    return chain;
  });

  return { queryBuilder, execute, builders };
};

type Statement = { sql: string; params: unknown[] };

/** Renders a statement for assertions: identifiers in backticks, values as `?` */
const render = (query: SQL): Statement => {
  const { sql: text, params } = query.toQuery({
    casing: {} as Parameters<SQL['toQuery']>[0]['casing'],
    escapeName: (name) => `\`${name}\``,
    escapeParam: () => '?',
    escapeString: (value) => `'${value}'`,
  });

  return { sql: text, params };
};

/**
 * Mocks the transaction: `execute` records the rendered statements and answers with the next
 * queued rows.
 */
const createTransaction = () => {
  const results: unknown[][] = [];
  const statements: Statement[] = [];

  const trx = {
    execute: jest.fn(async (query: SQL) => {
      statements.push(render(query));
      return { rows: results.shift() ?? [] };
    }),
  };

  return { trx, results, statements };
};

const updatesOf = (statements: Statement[]) =>
  statements.filter((statement) => statement.sql.startsWith('update'));

const createStrapi = ({ client = 'mysql' }: { client?: string } = {}) => {
  const { queryBuilder, execute, builders } = createQueryBuilder();
  const { trx, results: trxResults, statements } = createTransaction();

  const models: Record<string, boolean> = {
    [ARTICLE_UID]: true,
    [PAGE_UID]: true,
    [SINGLE_UID]: false,
  };

  const strapi = {
    getModel: jest.fn((uid: string) =>
      uid in models
        ? { attributes: models[uid] ? { [POSITION_ATTRIBUTE]: { type: 'integer' } } : {} }
        : undefined
    ),
    db: {
      queryBuilder,
      dialect: { client },
      table: jest.fn((name: string) => sql`${sql.identifier(name)}`),
      transaction: jest.fn(async (fn: (ctx: { trx: typeof trx }) => Promise<unknown>) =>
        fn({ trx })
      ),
      metadata: {
        get: jest.fn(() => ({
          tableName: 'articles',
          attributes: {
            [POSITION_ATTRIBUTE]: { type: 'integer' },
            documentId: { type: 'string', columnName: 'document_id' },
          },
        })),
      },
    },
    documents: { use: jest.fn() },
    log: { warn: jest.fn() },
  };

  return { strapi: strapi as any, execute, builders, trx, trxResults, statements };
};

describe('Custom order service', () => {
  let now: jest.SpyInstance<number, []> | undefined;

  beforeEach(() => {
    getAllConfigurations.mockResolvedValue([]);
  });

  afterEach(() => {
    now?.mockRestore();
    now = undefined;
    jest.clearAllMocks();
  });

  describe('isOrderable', () => {
    test('Only content types with the position attribute can be ordered', () => {
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      expect(service.isOrderable(ARTICLE_UID)).toBe(true);
      expect(service.isOrderable(SINGLE_UID)).toBe(false);
      expect(service.isOrderable('api::unknown.unknown')).toBe(false);
    });
  });

  describe('refresh / isEnabled', () => {
    test('Reads which content types have custom order turned on in their list view settings', async () => {
      getAllConfigurations.mockResolvedValue([
        { uid: ARTICLE_UID, settings: { customOrder: true } },
        { uid: PAGE_UID, settings: { customOrder: false } },
        { uid: SINGLE_UID, settings: { customOrder: true } },
        { settings: { customOrder: true } },
      ]);
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      await service.refresh();

      expect(service.isEnabled(ARTICLE_UID)).toBe(true);
      expect(service.isEnabled(PAGE_UID)).toBe(false);
      expect(service.isEnabled(SINGLE_UID)).toBe(false);
    });

    test('Keeps the result of the most recent refresh when two overlap', async () => {
      let resolveFirst: (
        value: Awaited<ReturnType<typeof getAllConfigurations>>
      ) => void = () => {};
      getAllConfigurations
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            })
        )
        .mockResolvedValueOnce([{ uid: PAGE_UID, settings: { customOrder: true } }]);
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      const first = service.refresh();
      const second = service.refresh();
      await second;
      resolveFirst([{ uid: ARTICLE_UID, settings: { customOrder: true } }]);
      await first;

      expect(service.isEnabled(PAGE_UID)).toBe(true);
      expect(service.isEnabled(ARTICLE_UID)).toBe(false);
    });

    test('Reads the settings again in the background once they are stale', async () => {
      now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      getAllConfigurations.mockResolvedValue([
        { uid: ARTICLE_UID, settings: { customOrder: true } },
      ]);
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      await service.refresh();
      expect(getAllConfigurations).toHaveBeenCalledTimes(1);

      // Fresh enough: trusted as is
      now.mockReturnValue(1_000 + ENABLED_CACHE_TTL_MS - 1);
      expect(service.isEnabled(ARTICLE_UID)).toBe(true);
      expect(getAllConfigurations).toHaveBeenCalledTimes(1);

      // Stale: answered from what is known, refreshed in the background, one refresh at a time
      now.mockReturnValue(1_000 + ENABLED_CACHE_TTL_MS);
      getAllConfigurations.mockResolvedValue([]);
      expect(service.isEnabled(ARTICLE_UID)).toBe(true);
      expect(service.isEnabled(ARTICLE_UID)).toBe(true);
      expect(getAllConfigurations).toHaveBeenCalledTimes(2);

      await flushPromises();

      expect(service.isEnabled(ARTICLE_UID)).toBe(false);
      expect(getAllConfigurations).toHaveBeenCalledTimes(2);
    });

    test('Gives a position to the rows that have none when refreshing in the background', async () => {
      now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      getAllConfigurations.mockResolvedValue([
        { uid: ARTICLE_UID, settings: { customOrder: true } },
      ]);
      const { strapi, execute, builders, trxResults, statements } = createStrapi();
      const service = createCustomOrderService({ strapi });
      await service.refresh();

      // A row without position, e.g. just imported
      now.mockReturnValue(1_000 + ENABLED_CACHE_TTL_MS);
      execute.mockResolvedValueOnce({ id: 9 }).mockResolvedValueOnce(undefined);
      trxResults.push([{ id: 9 }], [{ min: 4 }]);
      service.isEnabled(ARTICLE_UID);
      await flushPromises();

      expect(builders.map(({ uid }) => uid)).toEqual([ARTICLE_UID, CORE_STORE_UID]);
      expect(strapi.db.transaction).toHaveBeenCalledTimes(1);
      expect(updatesOf(statements)).toHaveLength(2);
    });

    test('Logs a failed background refresh and tries again next time', async () => {
      now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      await service.refresh();

      now.mockReturnValue(1_000 + ENABLED_CACHE_TTL_MS);
      const error = new Error('Database unavailable');
      getAllConfigurations.mockRejectedValueOnce(error);

      expect(service.isEnabled(ARTICLE_UID)).toBe(false);
      await flushPromises();

      expect(strapi.log.warn).toHaveBeenCalledWith(
        '[custom-order] Could not refresh the list of ordered content types',
        { error }
      );

      getAllConfigurations.mockResolvedValue([
        { uid: ARTICLE_UID, settings: { customOrder: true } },
      ]);
      expect(service.isEnabled(ARTICLE_UID)).toBe(false);
      await flushPromises();

      expect(service.isEnabled(ARTICLE_UID)).toBe(true);
      expect(getAllConfigurations).toHaveBeenCalledTimes(3);
    });
  });

  describe('withOrderLock', () => {
    test('Runs the work in a transaction, as the only writer of the order', async () => {
      const { strapi, execute, builders } = createStrapi();
      execute.mockResolvedValueOnce(undefined);
      const service = createCustomOrderService({ strapi });
      const work = jest.fn(async () => {
        // The lock is taken before the work starts
        expect(builders).toHaveLength(1);
        expect(strapi.db.transaction).toHaveBeenCalledTimes(1);

        return 'done';
      });

      await expect(service.withOrderLock(ARTICLE_UID, work)).resolves.toBe('done');

      expect(work).toHaveBeenCalledTimes(1);
      expect(builders[0].uid).toBe(CORE_STORE_UID);
      expect(builders[0].calls).toEqual(LOCK_CALLS);
    });
  });

  describe('getTopPosition', () => {
    test.each([
      [{ min: 3 }, 2],
      [{ min: '3' }, 2],
      [{ min: null }, 0],
      [undefined, 0],
    ])('Finds the position that comes before every other one (%p)', async (row, expected) => {
      const { strapi, execute, builders } = createStrapi();
      execute.mockResolvedValueOnce(row);
      const service = createCustomOrderService({ strapi });

      await expect(service.getTopPosition(ARTICLE_UID)).resolves.toBe(expected);

      expect(builders[0].uid).toBe(ARTICLE_UID);
      expect(builders[0].calls).toEqual([['min', POSITION_ATTRIBUTE], ['first']]);
    });
  });

  describe('syncDocumentPosition', () => {
    test('Gives the rows without position the position of their document, under the lock', async () => {
      const { strapi, execute, builders } = createStrapi();
      execute
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ [POSITION_ATTRIBUTE]: 5 })
        .mockResolvedValueOnce(undefined);
      const service = createCustomOrderService({ strapi });

      await service.syncDocumentPosition(ARTICLE_UID, 'doc');

      expect(strapi.db.transaction).toHaveBeenCalledTimes(1);
      expect(builders[0].uid).toBe(CORE_STORE_UID);
      expect(builders[0].calls).toEqual(LOCK_CALLS);
      expect(builders[1].calls).toEqual([
        ['select', [POSITION_ATTRIBUTE]],
        ['where', { documentId: 'doc', [POSITION_ATTRIBUTE]: { $notNull: true } }],
        ['first'],
      ]);
      expect(builders[2].calls).toEqual([
        ['update', { [POSITION_ATTRIBUTE]: 5 }],
        ['where', { documentId: 'doc', [POSITION_ATTRIBUTE]: { $null: true } }],
      ]);
    });

    test('Puts a document that has no position at all on top', async () => {
      const { strapi, execute, builders } = createStrapi();
      execute
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ min: 2 })
        .mockResolvedValueOnce(undefined);
      const service = createCustomOrderService({ strapi });

      await service.syncDocumentPosition(ARTICLE_UID, 'doc');

      expect(builders).toHaveLength(4);
      expect(builders[3].calls[0]).toEqual(['update', { [POSITION_ATTRIBUTE]: 1 }]);
    });
  });

  describe('assignMissingPositions', () => {
    test('Does nothing, without taking the lock, when every row has a position', async () => {
      const { strapi, execute, builders, trx } = createStrapi();
      execute.mockResolvedValueOnce(undefined);
      const service = createCustomOrderService({ strapi });

      await service.assignMissingPositions(ARTICLE_UID);

      expect(strapi.db.transaction).not.toHaveBeenCalled();
      expect(builders).toHaveLength(1);
      expect(builders[0].uid).toBe(ARTICLE_UID);
      expect(builders[0].calls).toEqual(MISSING_CHECK_CALLS);
      expect(trx.execute).not.toHaveBeenCalled();
    });

    test('Checks again under the lock, another writer may have given the positions', async () => {
      const { strapi, execute, builders, trxResults, statements } = createStrapi();
      execute.mockResolvedValueOnce({ id: 1 }).mockResolvedValueOnce(undefined);
      trxResults.push([]);
      const service = createCustomOrderService({ strapi });

      await service.assignMissingPositions(ARTICLE_UID);

      expect(strapi.db.transaction).toHaveBeenCalledTimes(1);
      expect(builders[1].uid).toBe(CORE_STORE_UID);
      expect(builders[1].calls).toEqual(LOCK_CALLS);
      expect(statements).toEqual([
        {
          sql: `select \`id\` from \`articles\` where \`${POSITION_ATTRIBUTE}\` is null limit 1`,
          params: [],
        },
      ]);
    });

    test('Orders the documents by creation when nothing is ordered yet', async () => {
      const { strapi, execute, trxResults, statements } = createStrapi();
      execute.mockResolvedValueOnce({ id: 1 }).mockResolvedValueOnce(undefined);
      trxResults.push([{ id: 1 }], [{ min: null }]);
      const service = createCustomOrderService({ strapi });

      await service.assignMissingPositions(ARTICLE_UID);

      // Each row takes the id of the first row of its document
      expect(updatesOf(statements)).toEqual([
        {
          sql: `update \`articles\` set \`${POSITION_ATTRIBUTE}\` = (${FIRST_ROW_ID_OF_DOCUMENT}) where \`${POSITION_ATTRIBUTE}\` is null`,
          params: [],
        },
      ]);
    });

    test('Puts the documents created while custom order was off on top, most recent first', async () => {
      const { strapi, execute, trxResults, statements } = createStrapi();
      execute.mockResolvedValueOnce({ id: 7 }).mockResolvedValueOnce(undefined);
      trxResults.push([{ id: 7 }], [{ min: 4 }]);
      const service = createCustomOrderService({ strapi });

      await service.assignMissingPositions(ARTICLE_UID);

      expect(updatesOf(statements)).toEqual([
        // Rows of documents that already have a position take it
        {
          sql: `update \`articles\` set \`${POSITION_ATTRIBUTE}\` = (${POSITION_OF_DOCUMENT}) where \`${POSITION_ATTRIBUTE}\` is null`,
          params: [],
        },
        // The others go above the current top
        {
          sql: `update \`articles\` set \`${POSITION_ATTRIBUTE}\` = ? - CAST((${FIRST_ROW_ID_OF_DOCUMENT}) AS SIGNED) where \`${POSITION_ATTRIBUTE}\` is null`,
          params: [4],
        },
      ]);
    });

    test('Subtracts the id directly on Postgres and SQLite', async () => {
      const { strapi, execute, trxResults, statements } = createStrapi({ client: 'postgres' });
      execute.mockResolvedValueOnce({ id: 7 }).mockResolvedValueOnce(undefined);
      trxResults.push([{ id: 7 }], [{ min: 4 }]);
      const service = createCustomOrderService({ strapi });

      await service.assignMissingPositions(ARTICLE_UID);

      expect(updatesOf(statements)[1]).toEqual({
        sql: `update \`articles\` set \`${POSITION_ATTRIBUTE}\` = ? - (${FIRST_ROW_ID_OF_DOCUMENT}) where \`${POSITION_ATTRIBUTE}\` is null`,
        params: [4],
      });
    });
  });

  describe('move', () => {
    const setupMove = ({
      from,
      anchor,
      plan,
    }: {
      from?: number;
      anchor?: number;
      plan: MovePlan | null;
    }) => {
      const { strapi, execute, builders } = createStrapi();
      execute
        // The lock, then the check that every row has a position
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(from === undefined ? undefined : { [POSITION_ATTRIBUTE]: from })
        .mockResolvedValueOnce(anchor === undefined ? undefined : { [POSITION_ATTRIBUTE]: anchor });
      jest.mocked(computeMove).mockReturnValue(plan);
      const service = createCustomOrderService({ strapi });

      return { service, strapi, builders };
    };

    const moveParams = {
      uid: ARTICLE_UID,
      documentId: 'a',
      anchorId: 'b',
      placement: 'after',
    } as const;

    test('Fails when the moved document or the anchor has no position', async () => {
      const { service, builders } = setupMove({ from: 3, anchor: undefined, plan: null });

      await expect(service.move(moveParams)).rejects.toThrow(errors.NotFoundError);
      expect(builders).toHaveLength(4);
    });

    test('Leaves a document that is already in place alone', async () => {
      const { service, strapi, builders } = setupMove({ from: 3, anchor: 2, plan: null });

      await service.move(moveParams);

      // The lock comes first, then positions are given to the rows that have none
      expect(strapi.db.transaction).toHaveBeenCalledTimes(1);
      expect(builders.map(({ uid }) => uid)).toEqual([
        CORE_STORE_UID,
        ARTICLE_UID,
        ARTICLE_UID,
        ARTICLE_UID,
      ]);
      expect(builders[0].calls).toEqual(LOCK_CALLS);
      expect(builders[1].calls).toEqual(MISSING_CHECK_CALLS);
      expect(computeMove).toHaveBeenCalledWith({ from: 3, anchor: 2, placement: 'after' });
    });

    test('Shifts the documents in between and places the document', async () => {
      const { service, builders } = setupMove({
        from: 1,
        anchor: 4,
        plan: { position: 4, shift: { from: 2, to: 4, by: -1 } },
      });

      await service.move(moveParams);

      expect(builders[4].calls).toEqual([
        ['where', { [POSITION_ATTRIBUTE]: { $gte: 2, $lte: 4 } }],
        ['decrement', POSITION_ATTRIBUTE],
      ]);
      expect(builders[5].calls).toEqual([
        ['update', { [POSITION_ATTRIBUTE]: 4 }],
        ['where', { documentId: 'a' }],
      ]);
    });

    test('Shifts every document from a position upwards when there is no upper bound', async () => {
      const { service, builders } = setupMove({
        from: 5,
        anchor: 5,
        plan: { position: 5, shift: { from: 5, to: null, by: 1 } },
      });

      await service.move({ ...moveParams, placement: 'before' });

      expect(builders[4].calls).toEqual([
        ['where', { [POSITION_ATTRIBUTE]: { $gte: 5 } }],
        ['increment', POSITION_ATTRIBUTE],
      ]);
      expect(builders[5].calls[0]).toEqual(['update', { [POSITION_ATTRIBUTE]: 5 }]);
    });

    test('Places the document without shifting anything when a slot is free', async () => {
      const { service, builders } = setupMove({
        from: 1,
        anchor: 4,
        plan: { position: 3, shift: null },
      });

      await service.move(moveParams);

      expect(builders).toHaveLength(5);
      expect(builders[4].calls).toEqual([
        ['update', { [POSITION_ATTRIBUTE]: 3 }],
        ['where', { documentId: 'a' }],
      ]);
    });
  });

  describe('bootstrap', () => {
    test('Gives positions to the ordered content types and plugs into the Document Service once', async () => {
      getAllConfigurations.mockResolvedValue([
        { uid: ARTICLE_UID, settings: { customOrder: true } },
        { uid: PAGE_UID, settings: { customOrder: true } },
      ]);
      const { strapi, execute, builders, trxResults } = createStrapi();
      // Only the articles have rows without position
      execute
        .mockResolvedValueOnce({ id: 1 })
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined);
      trxResults.push([{ id: 1 }], [{ min: null }]);
      const service = createCustomOrderService({ strapi });

      await service.bootstrap();
      await service.bootstrap();

      expect(getAllConfigurations).toHaveBeenCalledTimes(1);
      expect(builders.map(({ uid }) => uid)).toEqual([ARTICLE_UID, CORE_STORE_UID, PAGE_UID]);
      expect(strapi.db.transaction).toHaveBeenCalledTimes(1);
      expect(createDocumentMiddleware).toHaveBeenCalledTimes(1);
      expect(createDocumentMiddleware).toHaveBeenCalledWith(service);
      expect(strapi.documents.use).toHaveBeenCalledTimes(1);
    });
  });

  describe('applySettings', () => {
    test('Gives positions to the entries when custom order is turned on', async () => {
      getAllConfigurations.mockResolvedValue([
        { uid: ARTICLE_UID, settings: { customOrder: true } },
      ]);
      const { strapi, execute, trxResults } = createStrapi();
      execute.mockResolvedValueOnce({ id: 1 }).mockResolvedValueOnce(undefined);
      trxResults.push([{ id: 1 }], [{ min: null }]);
      const service = createCustomOrderService({ strapi });

      await service.applySettings(ARTICLE_UID, { customOrder: true });

      expect(strapi.db.transaction).toHaveBeenCalledTimes(1);
      expect(service.isEnabled(ARTICLE_UID)).toBe(true);
    });

    test('Only reads the settings again when custom order is turned off', async () => {
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      await service.applySettings(ARTICLE_UID, { customOrder: false });
      await service.applySettings(ARTICLE_UID, null);

      expect(strapi.db.transaction).not.toHaveBeenCalled();
      expect(getAllConfigurations).toHaveBeenCalledTimes(2);
    });

    test('Does not give positions to a content type that cannot be ordered', async () => {
      const { strapi } = createStrapi();
      const service = createCustomOrderService({ strapi });

      await service.applySettings(SINGLE_UID, { customOrder: true });

      expect(strapi.db.transaction).not.toHaveBeenCalled();
    });
  });
});
