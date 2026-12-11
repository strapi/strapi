import crypto from 'node:crypto';

const ADMIN_USERS_TABLE = 'admin_users';
const REGISTRATION_TOKEN_COLUMN = 'registration_token';
const REGISTRATION_TOKEN_EXPIRES_AT_COLUMN = 'registration_token_expires_at';

/** Kept here rather than imported, so this migration keeps doing what it did when it shipped. */
const DEFAULT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/** A sha256 hex digest. Invitation tokens were 40 hex characters, so never match. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

type Row = { id: number | string } & Record<string, string | null>;

type QueryBuilder = {
  select(...columns: string[]): QueryBuilder;
  where(column: string, value: unknown): QueryBuilder;
  whereNull(column: string): QueryBuilder;
  whereNotNull(column: string): QueryBuilder;
  update(values: Record<string, unknown>): Promise<unknown>;
  then: Promise<Row[]>['then'];
};

type TableBuilder = {
  datetime(column: string, options: { useTz: boolean; precision: number }): unknown;
};

export type MigrationTransaction = {
  schema: {
    hasTable(tableName: string): Promise<boolean>;
    hasColumn(tableName: string, columnName: string): Promise<boolean>;
    alterTable(tableName: string, callback: (table: TableBuilder) => void): Promise<unknown>;
  };
  (tableName: string): QueryBuilder;
};

type Migration = {
  name: string;
  up(trx: MigrationTransaction): Promise<void>;
  down(): Promise<void>;
};

const hashRegistrationToken = (token: string): string =>
  crypto.createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * Admin invitation tokens are now stored as their sha256 with an expiry. Pending invitations
 * created before hold the plaintext token and no expiry: hash each in place and give it the
 * default lifetime from now, so an outstanding link still works once.
 *
 * Internal migrations run before the schema sync, so the expiry column is created here when it
 * does not exist yet, with the column type the schema sync gives a `datetime` attribute.
 *
 * Only rows with no expiry are touched and a value already hashed is not hashed again, so running
 * it twice changes nothing.
 */
export const migrateAdminHashRegistrationTokens: Migration = {
  name: 'admin::hash-registration-tokens',
  async up(trx) {
    if (!(await trx.schema.hasTable(ADMIN_USERS_TABLE))) {
      return;
    }

    if (!(await trx.schema.hasColumn(ADMIN_USERS_TABLE, REGISTRATION_TOKEN_COLUMN))) {
      return;
    }

    if (!(await trx.schema.hasColumn(ADMIN_USERS_TABLE, REGISTRATION_TOKEN_EXPIRES_AT_COLUMN))) {
      await trx.schema.alterTable(ADMIN_USERS_TABLE, (table) => {
        table.datetime(REGISTRATION_TOKEN_EXPIRES_AT_COLUMN, { useTz: false, precision: 6 });
      });
    }

    const rows: Row[] = await trx(ADMIN_USERS_TABLE)
      .select('id', REGISTRATION_TOKEN_COLUMN)
      .whereNotNull(REGISTRATION_TOKEN_COLUMN)
      .whereNull(REGISTRATION_TOKEN_EXPIRES_AT_COLUMN);

    const expiresAt = new Date(Date.now() + DEFAULT_LIFETIME_MS);

    for (const row of rows) {
      const token = row[REGISTRATION_TOKEN_COLUMN] as string;

      await trx(ADMIN_USERS_TABLE)
        .where('id', row.id)
        .whereNull(REGISTRATION_TOKEN_EXPIRES_AT_COLUMN)
        .update({
          [REGISTRATION_TOKEN_COLUMN]: SHA256_HEX.test(token)
            ? token
            : hashRegistrationToken(token),
          [REGISTRATION_TOKEN_EXPIRES_AT_COLUMN]: expiresAt,
        });
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};
