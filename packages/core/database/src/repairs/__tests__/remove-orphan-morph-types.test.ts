import { sql } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';

import { removeOrphanMorphType } from '../operations/remove-orphan-morph-types';
import type { Database } from '../..';
import type { Query } from '../../connection';

const sqliteDialect = new SQLiteSyncDialect();

const PIVOT_COLUMN = 'component_type';
const DEFAULT_TYPE = 'default_mycompo';

describe('removeOrphanMorphType', () => {
  let mockDb: jest.Mocked<Database>;
  let statements: Array<{ sql: string; params: unknown[] }>;

  /** Tables whose morph types were read */
  const queriedTables = () =>
    statements
      .map(({ sql: text }) => text.match(/^select distinct "component_type" from "(\w+)"$/)?.[1])
      .filter(Boolean);

  /** The rows deleted, as [table, morph type] */
  const deletions = () =>
    statements
      .filter(({ sql: text }) => text.startsWith('delete'))
      .map(({ sql: text, params }) => [text.match(/^delete from "(\w+)"/)?.[1], params[0]]);

  beforeEach(() => {
    statements = [];
    mockDb = {
      metadata: {
        values: jest.fn(),
        get: jest.fn(),
      },
      table: (name: string) => sql.identifier(name),
      execute: jest.fn(async (query: Query) => {
        const rendered = sqliteDialect.sqlToQuery((query as any).getSQL());
        statements.push(rendered);
        if (rendered.sql.startsWith('select distinct')) {
          return {
            rows: ['validType', DEFAULT_TYPE].map((type) => ({ [PIVOT_COLUMN]: type })),
            affectedRows: 0,
          };
        }
        return { rows: [], affectedRows: 1 };
      }),
      logger: {
        debug: jest.fn(),
        error: jest.fn(),
      },
    } as unknown as jest.Mocked<Database>;
  });

  it('should log debug messages and remove orphan morph types', async () => {
    const mockMetadataMap = new Map([
      [
        'model1',
        {
          attributes: {
            someRelation: {
              type: 'relation',
              relation: 'morph',
              joinTable: {
                name: 'some_table',
                pivotColumns: [PIVOT_COLUMN],
              },
              target: 'someTarget',
            },
          },
        },
      ],
    ]);

    (mockDb.metadata.values as jest.Mock).mockReturnValue(mockMetadataMap.values());

    mockDb.metadata.get = jest.fn().mockImplementation((type: string) => {
      if (type === 'validType') {
        return {}; // Simulate valid metadata
      }
      throw new Error('Metadata not found'); // Simulate missing metadata
    }) as jest.MockedFunction<typeof mockDb.metadata.get>;

    await removeOrphanMorphType(mockDb, { pivot: PIVOT_COLUMN });

    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(`Removing orphaned morph type: "${PIVOT_COLUMN}"`)
    );
    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(`Removing invalid morph type "${DEFAULT_TYPE}"`)
    );
    expect(queriedTables()).toEqual(['some_table']);
    // only the type without metadata is deleted
    expect(deletions()).toEqual([['some_table', DEFAULT_TYPE]]);
  });

  it('should not query the database when there are no attributes with the specified pivot', async () => {
    const mockMetadataMap = new Map([
      [
        'model1',
        {
          attributes: {
            unrelatedRelation: {
              type: 'relation',
              relation: 'other',
              joinTable: {
                name: 'unrelated_table',
                pivotColumns: ['unrelated'],
              },
              target: 'someTarget',
            },
          },
        },
      ],
    ]);

    (mockDb.metadata.values as jest.Mock).mockReturnValue(mockMetadataMap.values());

    await removeOrphanMorphType(mockDb, { pivot: PIVOT_COLUMN });

    expect(mockDb.execute).not.toHaveBeenCalled();
    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(`Removing orphaned morph type: "${PIVOT_COLUMN}"`)
    );
  });

  it('should only query models with the specified pivot column', async () => {
    const mockMetadataMap = new Map([
      [
        'model1',
        {
          attributes: {
            someRelation: {
              type: 'relation',
              relation: 'morph',
              joinTable: {
                name: 'table_with_component_type',
                pivotColumns: [PIVOT_COLUMN],
              },
              target: 'someTarget',
            },
          },
        },
      ],
      [
        'model2',
        {
          attributes: {
            anotherRelation: {
              type: 'relation',
              relation: 'other',
              joinTable: {
                name: 'table_without_component_type',
                pivotColumns: ['other_column'],
              },
              target: 'anotherTarget',
            },
          },
        },
      ],
      [
        'model3',
        {
          attributes: {
            yetAnotherRelation: {
              type: 'relation',
              relation: 'morph',
              joinTable: {
                name: 'another_table_with_component_type',
                pivotColumns: [PIVOT_COLUMN],
              },
              target: 'yetAnotherTarget',
            },
          },
        },
      ],
    ]);

    (mockDb.metadata.values as jest.Mock).mockReturnValue(mockMetadataMap.values());

    mockDb.metadata.get = jest.fn().mockImplementation((type: string) => {
      if (type === 'validType') {
        return {}; // Simulate valid metadata
      }
      throw new Error('Metadata not found'); // Simulate missing metadata
    }) as jest.MockedFunction<typeof mockDb.metadata.get>;

    await removeOrphanMorphType(mockDb, { pivot: PIVOT_COLUMN });

    expect(queriedTables()).toContain('table_with_component_type');
    expect(queriedTables()).toContain('another_table_with_component_type');
    expect(queriedTables()).not.toContain('table_without_component_type');

    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(
        `Removing invalid morph type "${DEFAULT_TYPE}" from table "table_with_component_type".`
      )
    );
    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(
        `Removing invalid morph type "${DEFAULT_TYPE}" from table "another_table_with_component_type".`
      )
    );
  });

  it('should query the database when there is no target for component and entity join table', async () => {
    const mockMetadataMap = new Map([
      [
        'model1',
        {
          attributes: {
            someRelation: {
              type: 'relation',
              relation: 'morphToMany',
              joinTable: {
                name: 'countries_cmps',
                joinColumn: { name: 'entity_id', referencedColumn: 'id' },
                pivotColumns: ['entity_id', 'cmp_id', 'field', 'component_type'],
              },
            },
          },
        },
      ],
    ]);

    (mockDb.metadata.values as jest.Mock).mockReturnValue(mockMetadataMap.values());

    mockDb.metadata.get = jest.fn().mockImplementation((type: string) => {
      if (type === 'validType') {
        return {}; // Simulate valid metadata
      }
      throw new Error('Metadata not found'); // Simulate missing metadata
    }) as jest.MockedFunction<typeof mockDb.metadata.get>;

    await removeOrphanMorphType(mockDb, { pivot: PIVOT_COLUMN });

    expect(queriedTables()).toContain('countries_cmps');
    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(`Removing orphaned morph type: "${PIVOT_COLUMN}"`)
    );
    expect(mockDb.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining(
        `Removing invalid morph type "${DEFAULT_TYPE}" from table "countries_cmps".`
      )
    );
  });
});
