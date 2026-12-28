import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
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

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const bootId = async (): Promise<string | undefined> => {
  try {
    const res = await fetch(`${ctx.server.url}/api/tests/boot`, {
      signal: AbortSignal.timeout(2_000),
    });
    return ((await res.json()) as { bootId: string }).bootId;
  } catch {
    return undefined;
  }
};

const waitForRestart = async (previousBootId: string | undefined) => {
  expect(previousBootId).toEqual(expect.any(String));
  await vi.waitFor(
    async () => {
      const current = await bootId();
      expect(current).toEqual(expect.any(String));
      expect(current).not.toBe(previousBootId);
    },
    { timeout: 60_000, interval: 100 }
  );
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
};

// A component with media makes the cleanup pass load the zone with a populate per component type
const withMediaComponent = {
  uid: 'default.block-with-media',
  displayName: 'block-with-media',
  attributes: {
    title: { type: 'string' },
    picture: { type: 'media' },
  },
};

const removedComponent = {
  uid: 'default.block-removed',
  displayName: 'block-removed',
  attributes: {
    title: { type: 'string' },
  },
};

const WITH_MEDIA_UID: UID.Component = 'default.block-with-media';
const REMOVED_UID: UID.Component = 'default.block-removed';

const contentType = {
  displayName: 'zonewithremovedblock',
  singularName: 'zonewithremovedblock',
  pluralName: 'zonewithremovedblocks',
  draftAndPublish: true,
  attributes: {
    zone: {
      type: 'dynamiczone',
      components: [WITH_MEDIA_UID, REMOVED_UID],
    },
  },
};

const CT_UID: UID.ContentType = 'api::zonewithremovedblock.zonewithremovedblock';
const CM_URL = `/content-manager/collection-types/${CT_UID}`;

const zoneComponents = () =>
  runInServer<string[]>(ctx.server, 'removed-component', 'zoneComponents');

const findBlock = (uid: UID.Component, id: Data.ID) =>
  queryDb<Record<string, unknown> | null>(ctx.server, uid, 'findOne', { where: { id } });

const findZone = async (documentId: Data.DocumentID) => {
  const entry = await documents<{ zone: unknown[] }>(ctx.server, CT_UID, 'findOne', {
    documentId,
    populate: { zone: true },
  });

  return entry.zone;
};

describe('Dynamic zone holding a block of a component type removed from the zone', () => {
  const entries: Record<string, { documentId: Data.DocumentID; blockId: Data.ID }> = {};

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'dynamiczones-removed-component',
      scaffold(app) {
        scaffoldComponent(app, withMediaComponent);
        scaffoldComponent(app, removedComponent);
        scaffoldContentType(app, contentType);
        scaffoldServerScript(app, path.join(__dirname, 'server/removed-component.js'));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    // Entries holding a block of the type that is about to be removed from the zone
    for (const name of ['emptied', 'replaced', 'kept']) {
      const res = await rq({
        method: 'POST',
        url: CM_URL,
        body: { zone: [{ __component: REMOVED_UID, title: name }] },
      });

      expect(res.statusCode).toBe(201);
      entries[name] = { documentId: res.body.data.documentId, blockId: res.body.data.zone[0].id };
    }

    const previousBootId = await bootId();

    // Remove the component from the zone, as the Content-Type Builder does
    const res = await rq({
      method: 'PUT',
      url: `/content-type-builder/content-types/${CT_UID}`,
      body: {
        contentType: {
          ...contentType,
          attributes: { zone: { type: 'dynamiczone', components: [WITH_MEDIA_UID] } },
        },
      },
    });

    expect(res.statusCode).toBe(201);

    await waitForRestart(previousBootId);
  });

  afterAll(stopAllServers);

  test('The stored block survives the schema change', async () => {
    expect(await zoneComponents()).toEqual([WITH_MEDIA_UID]);
    await expect(findBlock(REMOVED_UID, entries.emptied.blockId)).resolves.toMatchObject({
      title: 'emptied',
    });
  });

  test('Emptying the zone deletes the block', async () => {
    const { documentId, blockId } = entries.emptied;

    const res = await rq({ method: 'PUT', url: `${CM_URL}/${documentId}`, body: { zone: [] } });

    expect(res.statusCode).toBe(200);
    await expect(findBlock(REMOVED_UID, blockId)).resolves.toBeNull();
    await expect(findZone(documentId)).resolves.toEqual([]);
  });

  test('Sending the block back with its id keeps it and updates it', async () => {
    const { documentId, blockId } = entries.kept;

    const res = await rq({
      method: 'PUT',
      url: `${CM_URL}/${documentId}`,
      body: { zone: [{ __component: REMOVED_UID, id: blockId, title: 'kept, renamed' }] },
    });

    expect(res.statusCode).toBe(200);
    await expect(findBlock(REMOVED_UID, blockId)).resolves.toMatchObject({
      title: 'kept, renamed',
    });
    await expect(findZone(documentId)).resolves.toMatchObject([
      { __component: REMOVED_UID, id: blockId, title: 'kept, renamed' },
    ]);
  });

  test('Replacing the block with one of a remaining type deletes it', async () => {
    const { documentId, blockId } = entries.replaced;

    const res = await rq({
      method: 'PUT',
      url: `${CM_URL}/${documentId}`,
      body: { zone: [{ __component: WITH_MEDIA_UID, title: 'new' }] },
    });

    expect(res.statusCode).toBe(200);
    await expect(findBlock(REMOVED_UID, blockId)).resolves.toBeNull();
    await expect(findZone(documentId)).resolves.toMatchObject([
      { __component: WITH_MEDIA_UID, title: 'new' },
    ]);
  });
});
