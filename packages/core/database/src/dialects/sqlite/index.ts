import path from 'path';
import fse from 'fs-extra';
import { sql } from 'drizzle-orm';

import type { Executor } from '../../connection';

import * as errors from '../../errors';
import Dialect from '../dialect';
import SqliteSchemaInspector from './schema-inspector';
import { registerVectorFunctions } from './vector-functions';
import type { Database } from '../..';

const UNSUPPORTED_OPERATORS = new Set(['$jsonSupersetOf']);

/** Keeps multi-row inserts under SQLite's bound-parameter and compound limits. */
const SQLITE_BATCH_INSERT_SIZE = 500;

export default class SqliteDialect extends Dialect {
  schemaInspector: SqliteSchemaInspector;

  constructor(db: Database) {
    super(db, 'sqlite');

    this.schemaInspector = new SqliteSchemaInspector(db);
  }

  getBatchInsertSize(): number {
    return SQLITE_BATCH_INSERT_SIZE;
  }

  configure(settings: Record<string, any>) {
    if (settings.filename === ':memory:' || settings.filename === '') {
      return;
    }

    settings.filename = path.resolve(settings.filename);
    fse.ensureDirSync(path.dirname(settings.filename));
  }

  useReturning() {
    return true;
  }

  async initialize(native: unknown, run: (sql: string) => Promise<unknown>) {
    await run('pragma foreign_keys = on');
    registerVectorFunctions(native);
  }

  /** Vectors are JSON arrays; distances are computed by functions registered on the connection. */
  supportsVectors() {
    return true;
  }

  canAlterConstraints() {
    return false;
  }

  /**
   * SQLite foreign keys are unnamed (declared inline on the table), so only
   * indexes need dropping. Queries run on `trx`: SQLite pools hold a single
   * connection, which the migration transaction already owns.
   */
  async dropSchemaObject(
    trx: Executor,
    { table, name }: { table: string; name: string }
  ): Promise<boolean> {
    const { rows: indexes } = await trx.execute<{ name: string }>(
      sql`pragma index_list(${sql.identifier(table)})`
    );

    if (!indexes.some((index) => index.name === name)) {
      return false;
    }

    await trx.execute(sql`DROP INDEX ${sql.identifier(name)}`);
    return true;
  }

  getSqlType(type: string) {
    switch (type) {
      // a JSON array of numbers
      case 'vector': {
        return 'jsonb';
      }
      case 'enum': {
        return 'text';
      }
      case 'double':
      case 'decimal': {
        return 'float';
      }
      case 'timestamp': {
        return 'datetime';
      }
      default: {
        return type;
      }
    }
  }

  supportsOperator(operator: string) {
    return !UNSUPPORTED_OPERATORS.has(operator);
  }

  async startSchemaUpdate() {
    await this.db.connection.execute(`pragma foreign_keys = off`);
  }

  async endSchemaUpdate() {
    await this.db.connection.execute(`pragma foreign_keys = on`);
  }

  transformErrors(error: NodeJS.ErrnoException) {
    switch (error.errno) {
      case 19: {
        throw new errors.NotNullError(); // TODO: extract column name
      }
      default: {
        super.transformErrors(error);
      }
    }
  }

  canAddIncrements() {
    return false;
  }
}
