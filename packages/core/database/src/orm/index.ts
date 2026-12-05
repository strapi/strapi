/**
 * The Drizzle engine of a `Database`: its tables, relations and connection.
 *
 * It is built from the database's metadata once the models are loaded, and is the only
 * place where Strapi's database config becomes a Drizzle connection.
 */
import { metadataToSchema } from '../schema/schema';
import { buildDrizzleTables, type DrizzleTables, type OrmDialect } from './tables';
import { buildDrizzleRelations } from './relations';
import { createOrmConnection, type OrmConnection } from './connection';

import type { Database } from '..';

export interface Orm {
  dialect: OrmDialect;
  tables: DrizzleTables;
  connection: OrmConnection;
}

export type DatabaseEngine = 'knex' | 'drizzle';

/** Logged at startup on the Knex engine */
export const KNEX_ENGINE_DEPRECATION =
  'The Knex database engine is deprecated in favour of Drizzle ORM and will be removed in Strapi v6. ' +
  "Switch with `settings: { engine: 'drizzle' }` in config/database or STRAPI_DB_ENGINE=drizzle. " +
  'Direct Knex access (`strapi.db.connection`, `getConnection()`) will be removed too: use the document service, ' +
  '`strapi.db.query()`, or `strapi.db.drizzle()` for SQL they do not cover.';

/** `settings.engine`, or the STRAPI_DB_ENGINE environment variable */
export const getEngine = (settings: { engine?: DatabaseEngine }): DatabaseEngine => {
  const engine = settings.engine ?? process.env.STRAPI_DB_ENGINE ?? 'knex';

  if (engine !== 'knex' && engine !== 'drizzle') {
    throw new Error(`Unknown database engine "${engine}": use "knex" or "drizzle"`);
  }

  return engine;
};

const toOrmDialect = (client: string): OrmDialect => {
  switch (client) {
    case 'sqlite':
      return 'sqlite';
    case 'postgres':
      return 'postgres';
    case 'mysql':
      return 'mysql';
    default:
      throw new Error(`The Drizzle engine does not support the ${client} client`);
  }
};

/** Strapi's (Knex) connection config, as the options of the Drizzle driver */
const toDriverConfig = (dialect: OrmDialect, connection: Record<string, any>) => {
  if (dialect === 'sqlite') {
    return { filename: connection.filename };
  }

  // `schema` is a Knex option: the tables carry their Postgres schema themselves
  const { schema, ...driverConfig } = connection;
  // `password` is non-enumerable on the connection config (see `connection.ts`): a spread drops it
  if (connection.password !== undefined) {
    driverConfig.password = connection.password;
  }
  return driverConfig;
};

export const createOrm = async (db: Database): Promise<Orm> => {
  const dialect = toOrmDialect(db.dialect.client);
  const knexConfig = db.config.connection as {
    connection: Record<string, any> | (() => Promise<Record<string, any>>);
    pool?: { min?: number; max?: number };
  };

  const connectionConfig =
    typeof knexConfig.connection === 'function'
      ? await knexConfig.connection()
      : knexConfig.connection;

  if (typeof knexConfig.connection === 'function') {
    db.dialect.configure(connectionConfig);
  }

  const tables = buildDrizzleTables(metadataToSchema(db.metadata), {
    dialect,
    schemaName: db.getSchemaName(),
  });
  const relations = buildDrizzleRelations(db.metadata, tables);

  const connection = await createOrmConnection({
    client: dialect,
    connection: toDriverConfig(dialect, connectionConfig),
    pool: knexConfig.pool,
    relations,
    // Listeners of Knex's `query` event (deprecated) also see the queries Drizzle sends
    onQuery: (sql, bindings) => db.connection.emit('query', { sql, bindings, engine: 'drizzle' }),
  });

  return { dialect, tables, connection };
};
