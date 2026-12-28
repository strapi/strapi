// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../helpers';

let ctx: TestApp;

const block = {
  displayName: 'timed-block',
  attributes: {
    name: {
      type: 'string',
    },
    clock: {
      type: 'time',
    },
  },
};

const BLOCK_UID: UID.Component = 'default.timed-block';

const page = {
  displayName: 'page-with-timed-blocks',
  singularName: 'page-with-timed-blocks',
  pluralName: 'page-with-timed-blocks-list',
  attributes: {
    blocks: {
      type: 'component',
      component: BLOCK_UID,
      repeatable: true,
    },
  },
};

const PAGE_UID: UID.ContentType = 'api::page-with-timed-blocks.page-with-timed-blocks';

type Block = { id: Data.ID; name: string; clock: string };
type Page = { documentId: Data.DocumentID; blocks: Block[] };

const updateCalls = () => runInServer<unknown[][]>(ctx.server, 'unchanged-save', 'updateCalls');

beforeAll(async () => {
  ctx = await setupApp({
    name: 'components-unchanged-save',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/unchanged-save.js'));
      scaffoldComponent(app, { uid: BLOCK_UID, ...block });
      scaffoldContentType(app, page);
    },
    seed: {},
  });
});

afterAll(stopAllServers);

describe('Saving an entry whose components did not change', () => {
  let documentId: Data.DocumentID;

  const storedBlocks = async () => {
    const entry = await documents<Page>(ctx.server, PAGE_UID, 'findOne', {
      documentId,
      populate: ['blocks'],
    });

    return entry.blocks.map(({ id, name, clock }) => ({ id, name, clock }));
  };

  beforeAll(async () => {
    ({ documentId } = await documents<Page>(ctx.server, PAGE_UID, 'create', {
      data: {
        blocks: [
          { name: 'one', clock: '10:30:00.000' },
          { name: 'two', clock: '11:00:00.000' },
        ],
      },
    }));

    // Repositories are cached by uid, so the spy sees the writes of the document service
    await runInServer(ctx.server, 'unchanged-save', 'spyOnUpdate', { uid: BLOCK_UID });
  });

  afterEach(async () => {
    await runInServer(ctx.server, 'unchanged-save', 'clearUpdateCalls');
  });

  test('The components are not written again when they are sent as they are stored', async () => {
    const blocks = await storedBlocks();

    const entry = await documents<Page>(ctx.server, PAGE_UID, 'update', {
      documentId,
      data: { blocks },
      populate: ['blocks'],
    });

    expect(await updateCalls()).toEqual([]);
    expect(entry.blocks.map(({ id }) => id)).toEqual(blocks.map(({ id }) => id));
  });

  test('Only the component whose data changed is written', async () => {
    const [first, second] = await storedBlocks();

    await documents(ctx.server, PAGE_UID, 'update', {
      documentId,
      data: { blocks: [first, { ...second, name: 'two updated' }] },
    });

    const calls = await updateCalls();
    expect(calls).toHaveLength(1);
    expect(calls).toContainEqual([expect.objectContaining({ where: { id: second.id } })]);
    await expect(storedBlocks()).resolves.toMatchObject([
      first,
      { ...second, name: 'two updated' },
    ]);
  });

  test('A time the database would not store is rejected, even when nothing else changed', async () => {
    const [first, second] = await storedBlocks();

    await expect(
      documents(ctx.server, PAGE_UID, 'update', {
        documentId,
        data: { blocks: [{ ...first, clock: '10:30' }, second] },
      })
    ).rejects.toThrow('Invalid time format, expected HH:mm:ss.SSS');
  });
});
