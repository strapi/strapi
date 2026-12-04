import { MARIADB, MYSQL } from './constants';
import type { Database } from '../..';

export interface Information {
  database: typeof MARIADB | typeof MYSQL | null;
  version: string | null;
}

const SQL_QUERIES = {
  VERSION: `SELECT version() as version`,
};

export default class MysqlDatabaseInspector {
  db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async getInformation(run?: (sql: string) => Promise<unknown>): Promise<Information> {
    let database: Information['database'];
    let versionNumber: Information['version'];
    try {
      const results = (
        run
          ? await run(SQL_QUERIES.VERSION)
          : (await this.db.connection.execute(SQL_QUERIES.VERSION)).rows
      ) as Array<{ version: string }>;
      const versionSplit = results[0].version.split('-');
      const databaseName = versionSplit[1];
      versionNumber = versionSplit[0];
      database = databaseName && databaseName.toLowerCase() === 'mariadb' ? MARIADB : MYSQL;
    } catch {
      return {
        database: null,
        version: null,
      };
    }

    return {
      database,
      version: versionNumber,
    };
  }
}
