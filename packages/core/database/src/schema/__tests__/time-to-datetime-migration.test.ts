import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

import { renderQuery } from '../../connection/utils';
import type { Query } from '../../connection';
import PostgresDialect from '../../dialects/postgresql';
import createBuilder from '../builder';

const pgDialect = new PgDialect();

describe('PostgreSQL Date Time Type Conversions in Schema Builder', () => {
  let db: any;
  let builder: ReturnType<typeof createBuilder>;
  /** Every statement run, rendered for postgres */
  let calls: Array<{ sql: string; params: unknown[] }> = [];
  /** What information_schema reports as the current type of the column */
  let currentColumnType: string | undefined;

  const record = async (query: Query) => {
    const rendered = renderQuery(pgDialect, query);
    calls.push(rendered);

    if (rendered.sql.includes('information_schema')) {
      return {
        rows: currentColumnType ? [{ data_type: currentColumnType }] : [],
        affectedRows: 0,
      };
    }

    return { rows: [], affectedRows: 0 };
  };

  beforeEach(() => {
    calls = [];
    currentColumnType = undefined;

    // Minimal mock for the database
    db = {
      config: {
        connection: {
          client: 'postgres',
        },
        settings: { forceMigration: true },
      },
      logger: {
        warn: jest.fn(),
        info: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
      },
      getSchemaName: jest.fn().mockReturnValue(null),
      table: (name: string) => sql.identifier(name),
      connection: {
        execute: jest.fn(record),
      },
      transaction: jest.fn(async (handler) => handler({ trx: { execute: jest.fn(record) } })),
      dialect: {
        client: 'postgres',
        startSchemaUpdate: jest.fn(),
        endSchemaUpdate: jest.fn(),
        schemaInspector: {
          getIndexes: jest.fn().mockResolvedValue([]),
          getForeignKeys: jest.fn().mockResolvedValue([]),
        },
        canAddIncrements: () => true,
        // the real conversions of the postgres dialect
        getColumnTypeConversionSQL: jest.fn((currentType: string, targetType: string) =>
          PostgresDialect.prototype.getColumnTypeConversionSQL.call(null, currentType, targetType)
        ),
      },
    };

    builder = createBuilder(db);
  });

  it('should handle time to datetime conversion with proper USING clause', async () => {
    // Mock information_schema response for time column
    currentColumnType = 'time without time zone';

    const schemaDiff = {
      tables: {
        added: [],
        removed: [],
        updated: [
          {
            name: 'my_times',
            columns: {
              added: [],
              removed: [],
              updated: [
                {
                  name: 'hour',
                  object: { name: 'hour', type: 'datetime', notNullable: false },
                },
              ],
              unchanged: [],
            },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: { added: [], removed: [], updated: [], unchanged: [] },
          },
        ],
        unchanged: [],
      },
    };

    await builder.updateSchema(schemaDiff);

    // Verify the custom ALTER statement was called
    const alterCall = calls.find(
      (call) =>
        call.sql.includes('ALTER TABLE') &&
        call.sql.includes('TYPE timestamp(6)') &&
        call.sql.includes('USING')
    );

    expect(alterCall).toEqual({
      sql: `ALTER TABLE "my_times" ALTER COLUMN "hour" TYPE timestamp(6) USING ('1970-01-01 ' || "hour"::text)::timestamp`,
      params: [],
    });

    // Verify information_schema was queried
    const schemaQuery = calls.find((call) => call.sql.includes('information_schema'));
    expect(schemaQuery).toBeDefined();
    expect(schemaQuery!.params).toEqual(['my_times', 'hour']);

    // Verify warning was logged with the new concise format
    expect(db.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Database type conversion: "my_times.hour" from "time without time zone" to "datetime". Time values will be converted to datetime with default date "1970-01-01". Original time values will be preserved.'
      )
    );
  });

  it('should handle datetime to time conversion with proper USING clause', async () => {
    // Mock information_schema response for timestamp column
    currentColumnType = 'timestamp without time zone';

    const schemaDiff = {
      tables: {
        added: [],
        removed: [],
        updated: [
          {
            name: 'my_times',
            columns: {
              added: [],
              removed: [],
              updated: [
                {
                  name: 'timestamp_field',
                  object: { name: 'timestamp_field', type: 'time', notNullable: false },
                },
              ],
              unchanged: [],
            },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: { added: [], removed: [], updated: [], unchanged: [] },
          },
        ],
        unchanged: [],
      },
    };

    await builder.updateSchema(schemaDiff);

    // Verify the custom ALTER statement was called for datetime to time
    const alterCall = calls.find(
      (call) =>
        call.sql.includes('ALTER TABLE') &&
        call.sql.includes('TYPE time(3)') &&
        call.sql.includes('USING')
    );

    expect(alterCall).toEqual({
      sql: 'ALTER TABLE "my_times" ALTER COLUMN "timestamp_field" TYPE time(3) USING "timestamp_field"::time',
      params: [],
    });

    // Verify warning was logged with the new concise format
    expect(db.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Database type conversion: "my_times.timestamp_field" from "timestamp without time zone" to "time". Datetime values will be converted to time only. Date information will be lost.'
      )
    );
  });

  it('should not apply special handling for non-PostgreSQL databases', async () => {
    // Change to MySQL
    db.config.connection.client = 'mysql';
    db.dialect.client = 'mysql';
    currentColumnType = 'time without time zone';

    const schemaDiff = {
      tables: {
        added: [],
        removed: [],
        updated: [
          {
            name: 'my_times',
            columns: {
              added: [],
              removed: [],
              updated: [
                {
                  name: 'hour',
                  object: { name: 'hour', type: 'datetime', notNullable: false },
                },
              ],
              unchanged: [],
            },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: { added: [], removed: [], updated: [], unchanged: [] },
          },
        ],
        unchanged: [],
      },
    };

    await builder.updateSchema(schemaDiff);

    // Should not query information_schema for MySQL
    const schemaQuery = calls.find((call) => call.sql.includes('information_schema'));
    expect(schemaQuery).toBeUndefined();
    expect(calls.some((call) => call.sql.includes('USING'))).toBe(false);
    expect(db.logger.warn).not.toHaveBeenCalled();
  });

  it('should handle columns with notNullable and defaultTo properties', async () => {
    // Mock information_schema response
    currentColumnType = 'time without time zone';

    const schemaDiff = {
      tables: {
        added: [],
        removed: [],
        updated: [
          {
            name: 'my_times',
            columns: {
              added: [],
              removed: [],
              updated: [
                {
                  name: 'hour',
                  object: {
                    name: 'hour',
                    type: 'datetime',
                    notNullable: true,
                    defaultTo: '2024-01-01 00:00:00',
                  },
                },
              ],
              unchanged: [],
            },
            indexes: { added: [], removed: [], updated: [], unchanged: [] },
            foreignKeys: { added: [], removed: [], updated: [], unchanged: [] },
          },
        ],
        unchanged: [],
      },
    };

    await builder.updateSchema(schemaDiff);

    // Verify SET NOT NULL was called
    const notNullCall = calls.find((call) => call.sql.includes('SET NOT NULL'));
    expect(notNullCall).toEqual({
      sql: 'ALTER TABLE "my_times" ALTER COLUMN "hour" SET NOT NULL',
      params: [],
    });

    // Verify SET DEFAULT was called with properly escaped value
    const defaultCall = calls.find((call) => call.sql.includes('SET DEFAULT'));
    expect(defaultCall).toEqual({
      sql: `ALTER TABLE "my_times" ALTER COLUMN "hour" SET DEFAULT '2024-01-01 00:00:00'`,
      params: [],
    });

    // Verify warning was logged with the new concise format
    expect(db.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Database type conversion: "my_times.hour" from "time without time zone" to "datetime". Time values will be converted to datetime with default date "1970-01-01". Original time values will be preserved.'
      )
    );
  });
});
