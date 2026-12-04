import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '@strapi/database';
import { unsignRichtextAndBlocksUrls } from '../unsign-richtext-and-blocks-urls';

/**
 * Runs the table and column guards against a real database on SQLite: the database decides
 * whether a column exists, so a mock of the checks cannot catch a misuse of them.
 */

const uid = 'api::article.article';

const contentTypes = {
  [uid]: {
    uid,
    attributes: {
      title: { type: 'string' },
      body: { type: 'richtext' },
      // Added in the same deploy as the upgrade: no column until the schema sync
      content: { type: 'blocks' },
    },
  },
};

describe('Upload | migrations | unsign-richtext-and-blocks-urls | SQLite', () => {
  const originalStrapi = global.strapi;
  let tmpDir: string;
  let database: Database;
  let db: Database;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-upload-unsign-'));
    database = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(tmpDir, 'data.db') },
        useNullAsDefault: true,
      },
      settings: { migrations: { dir: path.join(tmpDir, 'migrations') } },
      logger: { debug() {}, info() {}, warn() {}, error() {} } as any,
    });
    await database.init({ models: [] });

    await database.execute(
      'create table articles (id integer primary key autoincrement, title varchar(255), body text)'
    );

    // The real database, with the metadata of a content type whose table predates `content`
    db = Object.assign(Object.create(database), {
      metadata: {
        has: (key: string) => key === uid,
        get: () => ({
          tableName: 'articles',
          attributes: {
            title: { columnName: 'title' },
            body: { columnName: 'body' },
            content: { columnName: 'content' },
          },
        }),
      },
    }) as Database;
  });

  afterEach(async () => {
    await database.destroy();
    // The unit setup defines `strapi` with a setter that rejects `undefined` and `delete`
    global.strapi = originalStrapi ?? ({} as any);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('checks tables and columns on the transaction', async () => {
    await database.transaction(async ({ trx }) => {
      expect(await database.hasTable('articles', trx)).toBe(true);
      expect(await database.hasTable('missing', trx)).toBe(false);
      expect(await database.hasColumn('articles', 'body', trx)).toBe(true);
      expect(await database.hasColumn('articles', 'content', trx)).toBe(false);
    });
  });

  test('only selects the columns that exist', async () => {
    const findMany = jest.fn(async () => []);

    global.strapi = {
      plugins: { upload: { provider: { isPrivate: jest.fn().mockResolvedValue(true) } } },
      contentTypes,
      components: {},
      db: { query: jest.fn(() => ({ findMany })) },
      log: { warn: jest.fn(), info: jest.fn() },
    } as any;

    await database.transaction(async ({ trx }) => {
      await unsignRichtextAndBlocksUrls.up(trx, db);
    });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ select: ['id', 'body'] }));
  });
});
