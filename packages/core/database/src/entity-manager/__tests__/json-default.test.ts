import os from 'node:os';

import { Database } from '../..';
import type { Model } from '../../types';

const UID = 'api::setting.setting';

const models = [
  {
    uid: UID,
    singularName: 'setting',
    pluralName: 'settings',
    tableName: 'settings',
    attributes: {
      id: { type: 'increments' },
      name: { type: 'string' },
      options: { type: 'json', default: {} },
      tags: { type: 'json', default: () => ['a', 'b'] },
    },
  },
];

describe('Default values', () => {
  let db: Database;

  beforeEach(async () => {
    db = new Database({
      connection: { client: 'sqlite', connection: { filename: ':memory:' } },
      settings: { migrations: { dir: os.tmpdir() } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    db.metadata.loadModels(models as unknown as Model[]);
    // the entity manager opens its relation transaction on the global strapi
    global.strapi = { db, plugins: {} } as any;
    await db.connection.execute(
      'create table settings (id integer primary key autoincrement, name varchar(255), options text, tags text)'
    );
  });

  afterEach(async () => {
    await db.destroy();
    global.strapi = { plugins: {} } as any;
  });

  it('stores a json default as JSON text, like a value the caller sent', async () => {
    const created = await db.query(UID).create({ data: { name: 'one' } });

    expect(created).toMatchObject({ name: 'one', options: {}, tags: ['a', 'b'] });

    const { rows } = await db.connection.execute('select options, tags from settings');
    expect(rows).toEqual([{ options: '{}', tags: '["a","b"]' }]);
  });
});
