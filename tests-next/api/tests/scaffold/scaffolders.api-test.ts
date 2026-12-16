import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  databaseFromEnv,
  generateApp,
  readScaffoldedConfig,
  resetDatabase,
  scaffoldComponent,
  scaffoldConfig,
  scaffoldContentType,
  scaffoldPlugin,
  seed,
  startServer,
  stopAllServers,
  type App,
  type Server,
} from '@strapi/tests-shared';

import { port, request, worker } from '../helpers';

const database = databaseFromEnv();

let app: App;
let server: Server;
let token: string;

beforeAll(async () => {
  app = await generateApp({ name: `api-scaffold-${worker}` });
  await resetDatabase(app, database);

  // Everything is written before the one boot of this file.
  scaffoldComponent(app, {
    uid: 'shared.address',
    description: 'A postal address',
    icon: 'pinMap',
    collectionName: 'components_shared_address',
    attributes: { street: { type: 'string' }, city: { type: 'string' } },
  });
  scaffoldContentType(app, {
    singularName: 'restaurant',
    attributes: {
      name: { type: 'string', required: true },
      address: { type: 'component', component: 'shared.address', repeatable: false },
    },
  });
  scaffoldContentType(app, {
    singularName: 'homepage',
    pluralName: 'homepages',
    kind: 'singleType',
    description: 'The home page',
    draftAndPublish: true,
    attributes: { title: { type: 'string' } },
  });
  scaffoldConfig(app, 'api', { rest: { defaultLimit: 2 } });
  scaffoldConfig(app, 'api', { rest: { maxLimit: 50 } });
  // Read at boot: draft and publish types get a `firstPublishedAt` attribute.
  scaffoldConfig(app, 'features', { future: { experimental_firstPublishedAt: true } });
  // The app's .env has four keys: the scaffolded array replaces them, it doesn't merge with them.
  scaffoldConfig(app, 'server', { app: { keys: ['only-key'] } });
  scaffoldPlugin(app, 'users-permissions', { config: { jwt: { expiresIn: '1h' } } });

  server = await startServer(app, { port, database });

  const { apiTokens } = await seed(server, { apiTokens: [{ name: 'full', type: 'full-access' }] });
  token = apiTokens[0].accessKey;
});

afterAll(async () => {
  await stopAllServers();
});

describe('scaffoldContentType and scaffoldComponent', () => {
  test('a collection type with a component gets its Content API routes', async () => {
    await seed(server, {
      entries: ['Chez Paul', 'Le Bistrot', 'La Cantine'].map((name) => ({
        uid: 'api::restaurant.restaurant',
        data: { name, address: { street: '1 rue de Paris', city: 'Paris' } },
      })),
    });

    const res = await request(server, '/api/restaurants?populate=address&sort=name', { token });

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2); // api.rest.defaultLimit, scaffolded below
    expect(res.body.meta.pagination.total).toBe(3);
    expect(res.body.data[0]).toMatchObject({
      name: 'Chez Paul',
      address: { street: '1 rue de Paris', city: 'Paris' },
    });
  });

  test('a single type with draft and publish', async () => {
    const draft = await request(server, '/api/homepage?status=draft', {
      method: 'PUT',
      token,
      body: { data: { title: 'Draft' } },
    });
    expect(draft.status).toBe(200);

    // Without draft and publish, Strapi ignores `status` and this would return the entry.
    const unpublished = await request(server, '/api/homepage', { token });
    expect(unpublished.status).toBe(404);
    const drafts = await request(server, '/api/homepage?status=draft', { token });
    expect(drafts.body.data).toMatchObject({ title: 'Draft' });

    const put = await request(server, '/api/homepage?status=published', {
      method: 'PUT',
      token,
      body: { data: { title: 'Welcome' } },
    });
    expect(put.status).toBe(200);

    const res = await request(server, '/api/homepage', { token });
    expect(res.body.data).toMatchObject({ title: 'Welcome' });
  });

  test('writes the info and table names it is given', async () => {
    const component = await request(server, '/api/content-type-builder/components/shared.address', {
      token,
    });
    expect(component.status).toBe(200);
    expect(component.body.data.schema).toMatchObject({
      collectionName: 'components_shared_address',
      displayName: 'Address',
      description: 'A postal address',
      icon: 'pinMap',
    });

    const homepage = await request(
      server,
      '/api/content-type-builder/content-types/api::homepage.homepage',
      { token }
    );
    expect(homepage.status).toBe(200);
    expect(homepage.body.data.schema).toMatchObject({
      displayName: 'Homepage',
      description: 'The home page',
    });
  });

  test('rejects names Strapi would not load', () => {
    expect(() => scaffoldContentType(app, { singularName: 'BadName', attributes: {} })).toThrow(
      'kebab-case'
    );
    expect(() => scaffoldComponent(app, { uid: 'address', attributes: {} })).toThrow(
      '<category>.<name>'
    );
  });
});

describe('scaffoldConfig and scaffoldPlugin', () => {
  test('calls on the same file merge', async () => {
    const res = await request(server, '/api/tests/config?path=api.rest');
    expect(res.body.value).toMatchObject({ defaultLimit: 2, maxLimit: 50 });
  });

  test('boot-time config, such as a future flag, applies', async () => {
    // experimental_firstPublishedAt adds the attribute when Strapi loads the content types.
    const res = await request(server, '/api/homepage?status=published', {
      method: 'PUT',
      token,
      body: { data: { title: 'First published' } },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.firstPublishedAt).toEqual(expect.any(String));
  });

  test('arrays replace the app config in the config Strapi loads', async () => {
    const res = await request(server, '/api/tests/config?path=server.app.keys');
    expect(res.body.value).toEqual(['only-key']);
  });

  test('plugin config applies', async () => {
    const res = await request(server, '/api/tests/config?path=plugin::users-permissions.jwt');
    expect(res.body.value).toMatchObject({ expiresIn: '1h' });
  });

  test('calls on the same file replace arrays', () => {
    // Not in the app: `strapi develop` restarts when a config file changes.
    const offline: App = { ...app, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-')) };
    scaffoldConfig(offline, 'custom', { list: [1, 2, 3], nested: { a: 1 } });
    scaffoldConfig(offline, 'custom', { list: [4], nested: { b: 2 } });

    expect(readScaffoldedConfig(offline, 'custom')).toEqual({
      list: [4],
      nested: { a: 1, b: 2 },
    });
  });
});
