import createKnexQueryBuilder from './query-builder';
import { createDrizzleQueryBuilder } from '../orm/query/query-builder';

import type { Database } from '..';

/** A query builder on the database's engine: Drizzle when `db.orm` is set, Knex otherwise */
const createQueryBuilder: typeof createKnexQueryBuilder = (uid, db: Database, initialState) =>
  db.orm ? createDrizzleQueryBuilder(uid, db) : createKnexQueryBuilder(uid, db, initialState);

export { createQueryBuilder };
