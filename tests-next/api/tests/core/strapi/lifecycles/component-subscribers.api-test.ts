// Database lifecycles are what this file tests: the subscribers run in the server (server/component-subscribers.js).
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../helpers';

type Block = { id: Data.ID; name: string };
type LifecycleEvent = { model: { uid: string }; result: { id?: Data.ID } };

let ctx: TestApp;

const block = {
  uid: 'default.block',
  displayName: 'block',
  attributes: {
    name: {
      type: 'string',
    },
  },
};

const BLOCK_UID: UID.Component = 'default.block';

const page = {
  displayName: 'page-with-blocks',
  singularName: 'page-with-blocks',
  pluralName: 'page-with-blocks-list',
  draftAndPublish: true,
  attributes: {
    blocks: {
      type: 'component',
      component: BLOCK_UID,
      repeatable: true,
    },
  },
};

const PAGE_UID: UID.ContentType = 'api::page-with-blocks.page-with-blocks';

const blocksOf = async (documentId: Data.DocumentID, status = 'draft') => {
  const entry = await documents<{ blocks: Block[] }>(ctx.server, PAGE_UID, 'findOne', {
    documentId,
    status,
    populate: ['blocks'],
  });

  return entry.blocks;
};

const callsOf = (name: string) =>
  runInServer<LifecycleEvent[]>(ctx.server, 'component-subscribers', 'calls', { name });

describe('Lifecycle subscribers on components', () => {
  const subscribe = (name: string) =>
    runInServer(ctx.server, 'component-subscribers', 'subscribe', { name });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'lifecycles-component-subscribers',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/component-subscribers.js'));
        scaffoldComponent(app, block);
        scaffoldContentType(app, page);
      },
    });
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    await runInServer(ctx.server, 'component-subscribers', 'unsubscribeAll');
  });

  test('A subscriber to the update of a component receives one event per component on a save that changes nothing', async () => {
    await subscribe('afterUpdate');

    const { documentId } = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      PAGE_UID,
      'create',
      { data: { blocks: [{ name: 'one' }, { name: 'two' }] } }
    );
    const blocks = await blocksOf(documentId);

    await documents(ctx.server, PAGE_UID, 'update', {
      documentId,
      data: { blocks: blocks.map(({ id, name }) => ({ id, name })) },
    });

    const afterUpdate = await callsOf('afterUpdate');
    expect(afterUpdate).toHaveLength(2);
    expect(afterUpdate.map((event) => event.result.id).sort()).toEqual(
      blocks.map(({ id }) => id).sort()
    );
  });

  test('A subscriber that listens to every model does not receive delete-many events for components', async () => {
    await subscribe('afterDeleteMany');

    const { documentId } = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      PAGE_UID,
      'create',
      { data: { blocks: [{ name: 'one' }, { name: 'two' }] } }
    );
    await documents(ctx.server, PAGE_UID, 'publish', { documentId });
    const firstPublished = await blocksOf(documentId, 'published');

    // The second publish replaces the published row, components included
    await expect(documents(ctx.server, PAGE_UID, 'publish', { documentId })).resolves.toBeDefined();

    const secondPublished = await blocksOf(documentId, 'published');
    expect(secondPublished.map(({ name }) => name)).toEqual(['one', 'two']);
    expect(secondPublished.map(({ id }) => id)).not.toEqual(firstPublished.map(({ id }) => id));
    for (const { id } of firstPublished) {
      await expect(
        queryDb(ctx.server, BLOCK_UID, 'findOne', { where: { id } })
      ).resolves.toBeNull();
    }

    await expect(documents(ctx.server, PAGE_UID, 'delete', { documentId })).resolves.toBeDefined();
    const afterDeleteMany = await callsOf('afterDeleteMany');
    expect(afterDeleteMany.map((event) => event.model.uid)).not.toContain(BLOCK_UID);
  });
});
