import DatabaseError from './database';

/** A vector value or a vector query operand that cannot be used: caused by the input. */
export default class InvalidVectorError extends DatabaseError {
  constructor(message = 'Invalid vector, expected a non-empty array of finite numbers') {
    super(message);
    this.name = 'InvalidVectorError';
  }
}

/** The message of vector search queries on the Knex engine */
export const KNEX_VECTOR_SEARCH =
  'Vector search ($near, $nearest) needs the Drizzle query engine: set `settings.engine` to "drizzle" in the database configuration';
