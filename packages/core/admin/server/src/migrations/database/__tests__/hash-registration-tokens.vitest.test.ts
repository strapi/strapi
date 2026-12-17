import crypto from 'node:crypto';
import { describe, expect, test } from 'vitest';
import {
  migrateAdminHashRegistrationTokens,
  type MigrationTransaction,
} from '../hash-registration-tokens';

type Row = Record<string, unknown> & { id: number };

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * An in-memory `admin_users` table answering the few knex calls the migration makes, enough to
 * run it twice over the same rows.
 */
const createTable = (rows: Row[], { hasExpiryColumn = false } = {}) => {
  const columns = new Set(['id', 'registration_token']);
  if (hasExpiryColumn) {
    columns.add('registration_token_expires_at');
  }
  const addedColumns: string[] = [];

  const query = () => {
    const filters: Array<(row: Row) => boolean> = [];
    let selected: string[] | null = null;

    const builder = {
      select(...names: string[]) {
        selected = names;
        return builder;
      },
      where(column: string, value: unknown) {
        filters.push((row) => row[column] === value);
        return builder;
      },
      whereNull(column: string) {
        filters.push((row) => row[column] == null);
        return builder;
      },
      whereNotNull(column: string) {
        filters.push((row) => row[column] != null);
        return builder;
      },
      async update(values: Record<string, unknown>) {
        const matched = rows.filter((row) => filters.every((filter) => filter(row)));
        matched.forEach((row) => Object.assign(row, values));
        return matched.length;
      },
      then(resolve: (value: Row[]) => unknown, reject?: (reason: unknown) => unknown) {
        const matched = rows
          .filter((row) => filters.every((filter) => filter(row)))
          .map((row) =>
            selected ? Object.fromEntries(selected.map((name) => [name, row[name]])) : { ...row }
          );
        return Promise.resolve(matched as Row[]).then(resolve, reject);
      },
    };

    return builder;
  };

  const trx = Object.assign(query, {
    schema: {
      async hasTable(name: string) {
        return name === 'admin_users';
      },
      async hasColumn(_table: string, column: string) {
        return columns.has(column);
      },
      async alterTable(
        _table: string,
        build: (table: { datetime(column: string, options: object): void }) => void
      ) {
        const table = {
          datetime(column: string) {
            columns.add(column);
            addedColumns.push(column);
          },
        };
        build(table);
      },
    },
  }) as unknown as MigrationTransaction;

  return { trx, rows, addedColumns };
};

describe('admin::hash-registration-tokens', () => {
  const plaintext = 'a'.repeat(40);

  test('hashes pending invitations in place and gives them the default lifetime', async () => {
    const { trx, rows, addedColumns } = createTable([
      { id: 1, registration_token: plaintext },
      { id: 2, registration_token: null },
    ]);

    const before = Date.now();
    await migrateAdminHashRegistrationTokens.up(trx);

    expect(addedColumns).toEqual(['registration_token_expires_at']);
    expect(rows[0].registration_token).toBe(sha256(plaintext));
    const expiresAt = rows[0].registration_token_expires_at as Date;
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 7 * DAY_MS);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 7 * DAY_MS);

    // A registered user, with no token, is left alone
    expect(rows[1]).toEqual({ id: 2, registration_token: null });
  });

  test('running it again changes nothing', async () => {
    const { trx, rows } = createTable([{ id: 1, registration_token: plaintext }]);

    await migrateAdminHashRegistrationTokens.up(trx);
    const afterFirstRun = { ...rows[0] };
    await migrateAdminHashRegistrationTokens.up(trx);

    expect(rows[0]).toEqual(afterFirstRun);
    expect(rows[0].registration_token).toBe(sha256(plaintext));
  });

  test('does not hash a value that is already a hash, and leaves rows with an expiry alone', async () => {
    const alreadyHashed = sha256('issued-after-the-change');
    const expiry = new Date('2027-01-01T00:00:00.000Z');
    const { trx, rows } = createTable(
      [
        { id: 1, registration_token: alreadyHashed, registration_token_expires_at: null },
        { id: 2, registration_token: plaintext, registration_token_expires_at: expiry },
      ],
      { hasExpiryColumn: true }
    );

    await migrateAdminHashRegistrationTokens.up(trx);

    expect(rows[0].registration_token).toBe(alreadyHashed);
    expect(rows[0].registration_token_expires_at).toBeInstanceOf(Date);
    expect(rows[1]).toEqual({
      id: 2,
      registration_token: plaintext,
      registration_token_expires_at: expiry,
    });
  });

  test('does nothing when the table does not exist yet', async () => {
    const trx = Object.assign(
      () => {
        throw new Error('no query expected');
      },
      {
        schema: {
          async hasTable() {
            return false;
          },
          async hasColumn() {
            return false;
          },
          async alterTable() {
            throw new Error('no schema change expected');
          },
        },
      }
    ) as unknown as MigrationTransaction;

    await expect(migrateAdminHashRegistrationTokens.up(trx)).resolves.toBeUndefined();
  });
});
