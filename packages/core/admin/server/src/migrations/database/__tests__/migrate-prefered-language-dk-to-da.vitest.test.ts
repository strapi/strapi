import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from '@strapi/database';

import { migrateAdminPreferedLanguageDkToDa as migration } from '../migrate-prefered-language-dk-to-da';

const USER = 'admin::user';

const userModel = (withLanguage: boolean) => ({
  uid: USER,
  tableName: 'admin_users',
  singularName: 'user',
  attributes: {
    id: { type: 'increments' },
    email: { type: 'string' },
    ...(withLanguage ? { preferedLanguage: { type: 'string' } } : {}),
  },
});

describe.each(['knex', 'drizzle'] as const)(
  'migrate-prefered-language-dk-to-da (SQLite, %s engine)',
  (engine) => {
    let dir: string;

    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-admin-dk-to-da-'));
    });

    afterAll(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const withDb = async (
      name: string,
      { withLanguage, sync }: { withLanguage: boolean; sync: boolean },
      run: (db: Database) => Promise<void>
    ) => {
      const db = new Database({
        connection: {
          client: 'sqlite',
          connection: { filename: path.join(dir, `${name}.db`) },
          useNullAsDefault: true,
        },
        settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'm') } },
      } as any);

      // The entity manager reads `strapi.db`
      (global as any).strapi = { db, plugins: {} };

      try {
        await db.init({ models: [userModel(withLanguage)] as any });
        if (sync) {
          await db.schema.sync();
        }
        await run(db);
      } finally {
        await db.destroy();
      }
    };

    // As the internal migration provider runs it: in a transaction
    const up = (db: Database) => db.transaction(({ trx }) => migration.up(trx, db));

    it('rewrites dk to da and leaves the other languages', async () => {
      await withDb('rewrite', { withLanguage: true, sync: true }, async (db) => {
        for (const [email, preferedLanguage] of [
          ['a@x.io', 'dk'],
          ['b@x.io', 'en'],
          ['c@x.io', null],
          ['d@x.io', 'dk'],
        ]) {
          await db.query(USER).create({ data: { email, preferedLanguage } });
        }

        await up(db);

        const users = await db
          .query(USER)
          .findMany({ select: ['email', 'preferedLanguage'], orderBy: 'id' });
        expect(users).toEqual([
          { email: 'a@x.io', preferedLanguage: 'da' },
          { email: 'b@x.io', preferedLanguage: 'en' },
          { email: 'c@x.io', preferedLanguage: null },
          { email: 'd@x.io', preferedLanguage: 'da' },
        ]);
      });
    });

    it('does nothing without the prefered_language column', async () => {
      await withDb('no-column', { withLanguage: false, sync: true }, async (db) => {
        await db.query(USER).create({ data: { email: 'a@x.io' } });

        await expect(up(db)).resolves.toBeUndefined();
        expect(await db.query(USER).count()).toBe(1);
      });
    });

    it('does nothing without the admin_users table', async () => {
      await withDb('no-table', { withLanguage: true, sync: false }, async (db) => {
        await expect(up(db)).resolves.toBeUndefined();
        expect(await db.hasTable('admin_users')).toBe(false);
      });
    });
  }
);
