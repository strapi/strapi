import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '@strapi/database';
import { unsignRichtextAndBlocksUrls } from '../unsign-richtext-and-blocks-urls';

/**
 * Runs the table and column guards against a real SQLite database, on both query engines, in the
 * migration transaction: a mock cannot tell whether the checks see the schema.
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
  // Its table is not created yet
  'api::page.page': {
    uid: 'api::page.page',
    attributes: { body: { type: 'richtext' } },
  },
};

// The models as the database has them before the schema sync
const models = [
  {
    uid,
    tableName: 'articles',
    singularName: 'article',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      body: { type: 'richtext' },
    },
  },
  {
    uid: 'api::page.page',
    tableName: 'pages',
    singularName: 'page',
    attributes: { id: { type: 'increments' }, body: { type: 'richtext' } },
  },
];

describe('Upload | migrations | unsign-richtext-and-blocks-urls | SQLite', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-upload-unsign-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test.each(['knex', 'drizzle'] as const)(
    'only selects the columns that exist (%s engine)',
    async (engine) => {
      const db = new Database({
        connection: {
          client: 'sqlite',
          connection: { filename: path.join(dir, `${engine}.db`) },
          useNullAsDefault: true,
        },
        settings: { engine, forceMigration: true, migrations: { dir: path.join(dir, 'm') } },
      } as any);
      await db.init({ models: models as any });

      const findMany = jest.fn(async () => []);

      global.strapi = {
        plugins: { upload: { provider: { isPrivate: jest.fn().mockResolvedValue(true) } } },
        contentTypes,
        components: {},
        db: { query: jest.fn(() => ({ findMany })) },
        log: { warn: jest.fn(), info: jest.fn() },
      } as any;

      try {
        await db.connection.schema.dropTableIfExists('articles');
        await db.connection.schema.dropTableIfExists('pages');
        await db.connection.schema.createTable('articles', (table) => {
          table.increments('id');
          table.string('title');
          table.text('body');
        });

        await db.transaction(({ trx }) => unsignRichtextAndBlocksUrls.up(trx, db));

        expect(findMany).toHaveBeenCalledTimes(1);
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ select: ['id', 'body'] }));
      } finally {
        await db.destroy();
      }
    }
  );
});
