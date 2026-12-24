/**
 * Integration test: renaming a field in the Content-Type Builder generates a
 * migration that preserves the field's data across a restart (instead of
 * schema-sync dropping the old column and creating an empty new one).
 */

import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../helpers';
import type { Rq } from '../content-manager/utils/rq';
import { bootId, createAdminRq, ignoreSchemaFileChanges, waitForRestart } from './utils/restart';

let ctx: TestApp;
let rq: Rq;
let migrationsDir: string;

const SCRIPT = 'rename-migration';

const CT_UID: UID.ContentType = 'api::rename-test.rename-test';

// `status` is reserved when draft and publish is enabled; a hand-written or
// v4-era schema can still carry it when draft and publish is off.
const STATUS_UID: UID.ContentType = 'api::status-rename.status-rename';

const statusRenameContentType = {
  displayName: 'Status Rename',
  singularName: 'status-rename',
  pluralName: 'status-renames',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    status: { type: 'string' },
  },
};

const restart = async (previousBootId: string | undefined) => {
  rq = await waitForRestart(ctx.server, previousBootId);
};

const restartServer = async () => {
  await ctx.server.restart();
  rq = await createAdminRq(ctx.server);
};

const updateSchema = (data: Record<string, unknown>) =>
  rq({ method: 'POST', url: '/content-type-builder/update-schema', body: { data } });

const createContentType = () =>
  updateSchema({
    contentTypes: [
      {
        action: 'create',
        uid: CT_UID,
        displayName: 'Rename Test',
        singularName: 'rename-test',
        pluralName: 'rename-tests',
        kind: 'collectionType',
        draftAndPublish: false,
        attributes: [{ action: 'create', name: 'title', properties: { type: 'string' } }],
      },
    ],
    components: [],
  });

const renameAttribute = ({
  oldName,
  newName,
  extraAttributes = [],
}: {
  oldName: string;
  newName: string;
  extraAttributes?: Record<string, unknown>[];
}) =>
  updateSchema({
    contentTypes: [
      {
        action: 'update',
        uid: CT_UID,
        displayName: 'Rename Test',
        draftAndPublish: false,
        renames: [{ oldName, newName }],
        attributes: [
          { action: 'update', name: newName, properties: { type: 'string' } },
          ...extraAttributes,
        ],
      },
    ],
    components: [],
  });

const listEntries = (uid: UID.ContentType = CT_UID) =>
  rq({ method: 'GET', url: `/content-manager/collection-types/${uid}` });

const hasColumn = (uid: UID.ContentType, column: string) =>
  runInServer<boolean>(ctx.server, SCRIPT, 'hasColumn', { uid, column });

const hasTable = (table: string) => runInServer<boolean>(ctx.server, SCRIPT, 'hasTable', { table });

const joinTableOf = (uid: UID.Schema, attribute: string) =>
  runInServer<string>(ctx.server, SCRIPT, 'joinTable', { uid, attribute });

const countRows = (table: string, where?: Record<string, unknown>) =>
  runInServer<unknown>(ctx.server, SCRIPT, 'count', { table, where });

const selectRows = (table: string, where?: Record<string, unknown>) =>
  runInServer<Record<string, unknown>[]>(ctx.server, SCRIPT, 'rows', { table, where });

const loadedContentType = (uid: UID.ContentType) =>
  runInServer<{
    options: Record<string, unknown>;
    attributes: Record<string, Record<string, unknown>>;
  }>(ctx.server, SCRIPT, 'contentType', { uid });

const setRenameMigrations = (attributes: string) =>
  runInServer(ctx.server, SCRIPT, 'setRenameMigrations', { attributes });

const listRenameMigrationFiles = () => {
  if (!fs.existsSync(migrationsDir)) {
    return [];
  }

  return fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.rename-fields.js'));
};

interface Linked {
  documentId: Data.DocumentID;
}

beforeAll(async () => {
  ctx = await setupApp({
    name: 'ctb-rename-migration',
    scaffold(app) {
      ignoreSchemaFileChanges(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/rename-migration.js'));
      scaffoldContentType(app, statusRenameContentType);
    },
  });

  rq = await createAdminRq(ctx.server);
  migrationsDir = await runInServer<string>(ctx.server, SCRIPT, 'migrationsDir');
});

afterAll(stopAllServers);

describe('Content Type Builder - rename migration preserves data', () => {
  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await createContentType();
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    // Seed one entry under the original field name.
    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${CT_UID}`,
      body: { title: 'Hello World' },
    });
    expect(created.statusCode).toBe(201);
  });

  test('renaming a field preserves its data after restart', async () => {
    const previousBootId = await bootId(ctx.server);
    const res = await renameAttribute({ oldName: 'title', newName: 'heading' });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    // Column was renamed, not dropped/recreated.
    expect(await hasColumn(CT_UID, 'heading')).toBe(true);
    expect(await hasColumn(CT_UID, 'title')).toBe(false);

    // Data is preserved and served under the new field name.
    const { statusCode, body } = await listEntries();
    expect(statusCode).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].heading).toBe('Hello World');
  });

  test('rename + re-add: old name re-added as a new (empty) field keeps the renamed data', async () => {
    const previousBootId = await bootId(ctx.server);
    // heading -> title, and a brand-new "heading" field added in the same save.
    const res = await renameAttribute({
      oldName: 'heading',
      newName: 'title',
      extraAttributes: [{ action: 'create', name: 'heading', properties: { type: 'string' } }],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    expect(await hasColumn(CT_UID, 'title')).toBe(true);
    expect(await hasColumn(CT_UID, 'heading')).toBe(true);

    const { body } = await listEntries();
    expect(body.results).toHaveLength(1);
    // Data followed the rename back to "title"; the new "heading" is empty.
    expect(body.results[0].title).toBe('Hello World');
    expect(body.results[0].heading ?? null).toBeNull();
  });
});

describe('Content Type Builder - localized draft rename preserves data', () => {
  const LOCALIZED_UID: UID.ContentType = 'api::localized-rename.localized-rename';
  let documentId: Data.DocumentID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: LOCALIZED_UID,
          displayName: 'Localized Rename',
          singularName: 'localized-rename',
          pluralName: 'localized-renames',
          kind: 'collectionType',
          draftAndPublish: true,
          pluginOptions: { i18n: { localized: true } },
          attributes: [
            {
              action: 'create',
              name: 'title',
              properties: {
                type: 'string',
                pluginOptions: { i18n: { localized: true } },
              },
            },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const createdDocument = await documents<Linked>(ctx.server, LOCALIZED_UID, 'create', {
      locale: 'en',
      data: { title: 'Localized draft' },
    });
    documentId = createdDocument.documentId;
  });

  test('renaming a localized field preserves draft data after restart', async () => {
    const previousBootId = await bootId(ctx.server);
    const renamed = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: LOCALIZED_UID,
          displayName: 'Localized Rename',
          draftAndPublish: true,
          pluginOptions: { i18n: { localized: true } },
          renames: [{ oldName: 'title', newName: 'heading' }],
          attributes: [
            {
              action: 'update',
              name: 'heading',
              properties: {
                type: 'string',
                pluginOptions: { i18n: { localized: true } },
              },
            },
          ],
        },
      ],
      components: [],
    });
    expect(renamed.statusCode).toBe(200);

    await restart(previousBootId);

    const document = await documents<{ heading: string }>(ctx.server, LOCALIZED_UID, 'findOne', {
      documentId,
      locale: 'en',
      status: 'draft',
    });
    expect(document.heading).toBe('Localized draft');
  });
});

describe('Content Type Builder - swap migration preserves data', () => {
  const SWAP_CT_UID: UID.ContentType = 'api::swap-test.swap-test';

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: SWAP_CT_UID,
          displayName: 'Swap Test',
          singularName: 'swap-test',
          pluralName: 'swap-tests',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'fieldA', properties: { type: 'string' } },
            { action: 'create', name: 'fieldB', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${SWAP_CT_UID}`,
      body: { fieldA: 'Value A', fieldB: 'Value B' },
    });
    expect(created.statusCode).toBe(201);
  });

  test('swapping two field names in one save preserves both values', async () => {
    const previousBootId = await bootId(ctx.server);
    // A swap is performed in the CTB by routing through an intermediate name (the
    // CTB forbids two fields sharing a name). The admin records that exact path
    // and the migration replays it verbatim — no synthetic temp column.
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: SWAP_CT_UID,
          displayName: 'Swap Test',
          draftAndPublish: false,
          renames: [
            { oldName: 'fieldA', newName: 'tmpField' },
            { oldName: 'fieldB', newName: 'fieldA' },
            { oldName: 'tmpField', newName: 'fieldB' },
          ],
          attributes: [
            { action: 'update', name: 'fieldB', properties: { type: 'string' } },
            { action: 'update', name: 'fieldA', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    expect(await hasColumn(SWAP_CT_UID, 'field_a')).toBe(true);
    expect(await hasColumn(SWAP_CT_UID, 'field_b')).toBe(true);

    const { statusCode, body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${SWAP_CT_UID}`,
    });
    expect(statusCode).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].fieldA).toBe('Value B');
    expect(body.results[0].fieldB).toBe('Value A');
  });
});

describe('Content Type Builder - ordered name reuse preserves data', () => {
  const REUSE_UID: UID.ContentType = 'api::ordered-reuse.ordered-reuse';

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: REUSE_UID,
          displayName: 'Ordered Reuse',
          singularName: 'ordered-reuse',
          pluralName: 'ordered-reuses',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'fieldA', properties: { type: 'string' } },
            { action: 'create', name: 'fieldB', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${REUSE_UID}`,
      body: { fieldA: 'Value A', fieldB: 'Value B' },
    });
    expect(created.statusCode).toBe(201);
  });

  test('replays A -> C, B -> A, A -> B in order and preserves both values', async () => {
    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: REUSE_UID,
          displayName: 'Ordered Reuse',
          draftAndPublish: false,
          renames: [
            { oldName: 'fieldA', newName: 'fieldC' },
            { oldName: 'fieldB', newName: 'fieldA' },
            { oldName: 'fieldA', newName: 'fieldB' },
          ],
          attributes: [
            { action: 'update', name: 'fieldB', properties: { type: 'string' } },
            { action: 'update', name: 'fieldC', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const { statusCode, body } = await listEntries(REUSE_UID);
    expect(statusCode).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].fieldB).toBe('Value B');
    expect(body.results[0].fieldC).toBe('Value A');
    expect(body.results[0].fieldA).toBeUndefined();
  });
});

describe('Content Type Builder - relation rename preserves data', () => {
  const TAG_UID: UID.ContentType = 'api::reltag.reltag';
  const OWNER_UID: UID.ContentType = 'api::relowner.relowner';

  let tagDocId: Data.DocumentID;
  let ownerDocId: Data.DocumentID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdTypes = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: TAG_UID,
          displayName: 'Rel Tag',
          singularName: 'reltag',
          pluralName: 'reltags',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [{ action: 'create', name: 'name', properties: { type: 'string' } }],
        },
        {
          action: 'create',
          uid: OWNER_UID,
          displayName: 'Rel Owner',
          singularName: 'relowner',
          pluralName: 'relowners',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'name', properties: { type: 'string' } },
            {
              action: 'create',
              name: 'tags',
              properties: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
            },
          ],
        },
      ],
      components: [],
    });
    expect(createdTypes.statusCode).toBe(200);
    await restart(previousBootId);

    const tag = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${TAG_UID}`,
      body: { name: 'Tech' },
    });
    expect(tag.statusCode).toBe(201);
    tagDocId = tag.body.data.documentId;

    const owner = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${OWNER_UID}`,
      body: { name: 'Article', tags: [tagDocId] },
    });
    expect(owner.statusCode).toBe(201);
    ownerDocId = owner.body.data.documentId;
  });

  test('renaming a many-to-many relation field preserves the linked records', async () => {
    const oldJoinTable = await joinTableOf(OWNER_UID, 'tags');
    expect(await hasTable(oldJoinTable)).toBe(true);
    expect(await countRows(oldJoinTable)).toBeDefined();

    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: OWNER_UID,
          displayName: 'Rel Owner',
          draftAndPublish: false,
          renames: [{ oldName: 'tags', newName: 'labels' }],
          attributes: [
            { action: 'update', name: 'name', properties: { type: 'string' } },
            {
              action: 'update',
              name: 'labels',
              properties: { type: 'relation', relation: 'manyToMany', target: TAG_UID },
            },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const newJoinTable = await joinTableOf(OWNER_UID, 'labels');
    expect(newJoinTable).not.toBe(oldJoinTable);
    // The join table was renamed (data carried over), not dropped + recreated empty.
    expect(await hasTable(newJoinTable)).toBe(true);
    expect(await hasTable(oldJoinTable)).toBe(false);

    const rows = await selectRows(newJoinTable);
    expect(rows).toHaveLength(1);

    // And the relation still resolves under the new field name (the content
    // manager returns relations as a `{ count }` summary in the detail view).
    const { statusCode, body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${OWNER_UID}/${ownerDocId}`,
    });
    expect(statusCode).toBe(200);
    expect(body.data.labels.count).toBe(1);
  });
});

describe('Content Type Builder - component rename preserves data', () => {
  const COMP_UID: UID.Component = 'default.rename-box';
  const HOST_UID: UID.ContentType = 'api::cmphost.cmphost';

  let hostDocId: Data.DocumentID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdTypes = await updateSchema({
      components: [
        {
          action: 'create',
          uid: COMP_UID,
          category: 'default',
          displayName: 'Rename Box',
          icon: 'apps',
          attributes: [{ action: 'create', name: 'label', properties: { type: 'string' } }],
        },
      ],
      contentTypes: [
        {
          action: 'create',
          uid: HOST_UID,
          displayName: 'Cmp Host',
          singularName: 'cmphost',
          pluralName: 'cmphosts',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            {
              action: 'create',
              name: 'box',
              properties: { type: 'component', component: COMP_UID, repeatable: false },
            },
          ],
        },
      ],
    });
    expect(createdTypes.statusCode).toBe(200);
    await restart(previousBootId);

    const host = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${HOST_UID}`,
      body: { box: { label: 'Hello' } },
    });
    expect(host.statusCode).toBe(201);
    hostDocId = host.body.data.documentId;
  });

  test('renaming a component field preserves the embedded component data', async () => {
    const linkTable = await joinTableOf(HOST_UID, 'box');
    expect(await countRows(linkTable, { field: 'box' })).toBeDefined();

    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: HOST_UID,
          displayName: 'Cmp Host',
          draftAndPublish: false,
          renames: [{ oldName: 'box', newName: 'panel' }],
          attributes: [
            {
              action: 'update',
              name: 'panel',
              properties: { type: 'component', component: COMP_UID, repeatable: false },
            },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    // The link row's `field` value was updated from `box` to `panel`.
    const newLinkTable = await joinTableOf(HOST_UID, 'panel');
    const panelRows = await selectRows(newLinkTable, { field: 'panel' });
    expect(panelRows).toHaveLength(1);
    const boxRows = await selectRows(newLinkTable, { field: 'box' });
    expect(boxRows).toHaveLength(0);

    // And the embedded component data is still served under the new field name.
    const { statusCode, body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${HOST_UID}/${hostDocId}`,
      qs: { populate: ['panel'] },
    });
    expect(statusCode).toBe(200);
    expect(body.data.panel.label).toBe('Hello');
  });

  test('renaming a field inside the component preserves the embedded value', async () => {
    const previousBootId = await bootId(ctx.server);
    // Rename `label -> title` on the component itself (a scalar column on the
    // component's own table, shared across every type that embeds it).
    const res = await updateSchema({
      contentTypes: [],
      components: [
        {
          action: 'update',
          uid: COMP_UID,
          category: 'default',
          displayName: 'Rename Box',
          icon: 'apps',
          renames: [{ oldName: 'label', newName: 'title' }],
          attributes: [{ action: 'update', name: 'title', properties: { type: 'string' } }],
        },
      ],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const { statusCode, body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${HOST_UID}/${hostDocId}`,
    });
    expect(statusCode).toBe(200);
    // The value followed the column rename inside the component.
    expect(body.data.panel.title).toBe('Hello');
    expect(body.data.panel.label ?? null).toBeNull();
  });
});

describe('Content Type Builder - media rename preserves data', () => {
  const MEDIA_HOST_UID: UID.ContentType = 'api::media-host.media-host';

  let hostDocId: Data.DocumentID;
  let fileId: Data.ID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: MEDIA_HOST_UID,
          displayName: 'Media Host',
          singularName: 'media-host',
          pluralName: 'media-hosts',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'cover', properties: { type: 'media', multiple: false } },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    // Seed a file row directly (no real upload needed) and link it via the media field.
    const file = await queryDb<{ id: Data.ID }>(ctx.server, 'plugin::upload.file', 'create', {
      data: {
        name: 'pic.png',
        hash: 'pic_hash',
        ext: '.png',
        mime: 'image/png',
        size: 1,
        url: '/uploads/pic.png',
        provider: 'local',
        folderPath: '/',
      },
    });
    fileId = file.id;

    const host = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${MEDIA_HOST_UID}`,
      body: { cover: fileId },
    });
    expect(host.statusCode).toBe(201);
    hostDocId = host.body.data.documentId;
  });

  test('renaming a media field preserves the linked file (scoped by related_type)', async () => {
    const morphTable = await joinTableOf('plugin::upload.file', 'related');
    const before = await selectRows(morphTable, { field: 'cover' });
    expect(before.length).toBeGreaterThanOrEqual(1);

    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: MEDIA_HOST_UID,
          displayName: 'Media Host',
          draftAndPublish: false,
          renames: [{ oldName: 'cover', newName: 'photo' }],
          attributes: [
            { action: 'update', name: 'photo', properties: { type: 'media', multiple: false } },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    // The morph row's `field` value was migrated from `cover` to `photo`.
    const photoRows = await selectRows(morphTable, { field: 'photo' });
    expect(photoRows).toHaveLength(1);
    const coverRows = await selectRows(morphTable, { field: 'cover' });
    expect(coverRows).toHaveLength(0);

    // And the file still resolves under the new field name.
    const { statusCode, body } = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${MEDIA_HOST_UID}/${hostDocId}`,
    });
    expect(statusCode).toBe(200);
    expect(body.data.photo).toBeTruthy();
    expect(body.data.photo.id).toBe(fileId);
  });
});

describe('Content Type Builder - delete-then-reuse-name guard', () => {
  const EDGE_UID: UID.ContentType = 'api::edge-test.edge-test';

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: EDGE_UID,
          displayName: 'Edge Test',
          singularName: 'edge-test',
          pluralName: 'edge-tests',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'alpha', properties: { type: 'string' } },
            { action: 'create', name: 'beta', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${EDGE_UID}`,
      body: { alpha: 'A', beta: 'B' },
    });
    expect(created.statusCode).toBe(201);
  });

  test('rejects deleting a field and reusing its name for a rename in the same save', async () => {
    // Delete `beta` while renaming `alpha -> beta` in one save. The old `beta`
    // column still physically exists at migration time (the drop is deferred to
    // schema-sync), so renaming `alpha -> beta` would collide. Strapi's
    // unique-attribute-name validation rejects this up front, so no migration
    // ever runs and there is no data-loss path. (The supported flow is two
    // saves: delete `beta`, then rename `alpha -> beta`.)
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: EDGE_UID,
          displayName: 'Edge Test',
          draftAndPublish: false,
          renames: [{ oldName: 'alpha', newName: 'beta' }],
          attributes: [
            { action: 'delete', name: 'beta' },
            { action: 'update', name: 'beta', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(400);

    // Data is untouched: both original fields still resolve after a restart.
    await restartServer();
    const { body } = await listEntries(EDGE_UID);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].alpha).toBe('A');
    expect(body.results[0].beta).toBe('B');
  });
});

describe('Content Type Builder - target-occupied guard', () => {
  const OCCUPIED_UID: UID.ContentType = 'api::occupied-test.occupied-test';

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: OCCUPIED_UID,
          displayName: 'Occupied Test',
          singularName: 'occupied-test',
          pluralName: 'occupied-tests',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'title', properties: { type: 'string' } },
            { action: 'create', name: 'body', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${OCCUPIED_UID}`,
      body: { title: 'T', body: 'B' },
    });
    expect(created.statusCode).toBe(201);
  });

  test('refuses a hop whose target field still exists instead of writing a migration', async () => {
    // A truncated chain: only `tmp -> title` of a swap reaches the server while
    // `title` is still live. Replaying it would collide with the existing
    // column (schema-sync drops it only after migrations), so the builder
    // refuses the hop and logs a warning; no `rename-fields` file is written.
    const logMark = ctx.server.logMark();
    const migrationFilesBefore = listRenameMigrationFiles();

    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: OCCUPIED_UID,
          displayName: 'Occupied Test',
          draftAndPublish: false,
          renames: [{ oldName: 'tmp', newName: 'title' }],
          attributes: [
            { action: 'update', name: 'title', properties: { type: 'string' } },
            { action: 'update', name: 'body', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);
    expect(ctx.server.logs(logMark)).toContain(
      'the target field still exists in the current schema'
    );
    expect(listRenameMigrationFiles()).toEqual(migrationFilesBefore);

    // `title` keeps its data after the reload.
    const { body } = await listEntries(OCCUPIED_UID);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].title).toBe('T');
    expect(body.results[0].body).toBe('B');
  });
});

describe('Content Type Builder - rename migrations disabled', () => {
  const NEVER_UID: UID.ContentType = 'api::never-rename.never-rename';

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: NEVER_UID,
          displayName: 'Never Rename',
          singularName: 'never-rename',
          pluralName: 'never-renames',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [{ action: 'create', name: 'title', properties: { type: 'string' } }],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const created = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${NEVER_UID}`,
      body: { title: 'Legacy data' },
    });
    expect(created.statusCode).toBe(201);
  });

  test("keeps legacy drop-and-recreate behavior when renameMigrations is 'never'", async () => {
    // The CTB schema service reads the plugin config at save time, so setting the
    // loaded test app's config here exercises the real `never` branch.
    await setRenameMigrations('never');
    const schema = await rq({ method: 'GET', url: '/content-type-builder/schema' });
    expect(schema.body.data.settings.renameMigrations.attributes).toBe('never');
    const migrationFilesBefore = listRenameMigrationFiles();

    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: NEVER_UID,
          displayName: 'Never Rename',
          draftAndPublish: false,
          renames: [{ oldName: 'title', newName: 'heading' }],
          attributes: [{ action: 'update', name: 'heading', properties: { type: 'string' } }],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);
    expect(listRenameMigrationFiles()).toEqual(migrationFilesBefore);

    expect(await hasColumn(NEVER_UID, 'heading')).toBe(true);
    expect(await hasColumn(NEVER_UID, 'title')).toBe(false);

    const { statusCode, body } = await listEntries(NEVER_UID);
    expect(statusCode).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].heading ?? null).toBeNull();
  });
});

describe('Content Type Builder - bidirectional relation renames keep their links', () => {
  // Renaming either side of a bidirectional relation must keep the owning side
  // (and therefore the join table) where it is. Renaming the inverse side used
  // to make it the owner, so sync created a new, empty join table.
  const CAT_UID: UID.ContentType = 'api::bicat.bicat';
  const ART_UID: UID.ContentType = 'api::biart.biart';

  const relation = (relationType: string, target: UID.ContentType, targetAttribute: string) => ({
    type: 'relation',
    relation: relationType,
    target,
    targetAttribute,
  });

  // Current attribute names, updated as the tests rename them.
  const names = {
    cats: 'cats',
    arts: 'arts',
    related: 'related',
    relatedBy: 'relatedBy',
    lead: 'lead',
    leadArts: 'leadArts',
    feature: 'feature',
    featuredIn: 'featuredIn',
  };

  const artAttributes = (action = 'update') => [
    { action, name: 'name', properties: { type: 'string' } },
    { action, name: names.cats, properties: relation('manyToMany', CAT_UID, names.arts) },
    { action, name: names.lead, properties: relation('manyToOne', CAT_UID, names.leadArts) },
    { action, name: names.feature, properties: relation('oneToOne', CAT_UID, names.featuredIn) },
    { action, name: names.related, properties: relation('manyToMany', ART_UID, names.relatedBy) },
    { action, name: names.relatedBy, properties: relation('manyToMany', ART_UID, names.related) },
  ];

  const catAttributes = () => [
    { action: 'update', name: 'name', properties: { type: 'string' } },
    { action: 'update', name: names.arts, properties: relation('manyToMany', ART_UID, names.cats) },
    {
      action: 'update',
      name: names.leadArts,
      properties: relation('oneToMany', ART_UID, names.lead),
    },
    {
      action: 'update',
      name: names.featuredIn,
      properties: relation('oneToOne', ART_UID, names.feature),
    },
  ];

  type Renames = { oldName: string; newName: string }[];

  const updateArt = (renames: Renames) =>
    updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: ART_UID,
          displayName: 'Bi Art',
          draftAndPublish: false,
          renames,
          attributes: artAttributes(),
        },
      ],
      components: [],
    });

  const updateCat = (renames: Renames) =>
    updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: CAT_UID,
          displayName: 'Bi Cat',
          draftAndPublish: false,
          renames,
          attributes: catAttributes(),
        },
      ],
      components: [],
    });

  const findOne = <T>(uid: UID.ContentType, documentId: Data.DocumentID, populate: string[]) =>
    documents<T>(ctx.server, uid, 'findOne', { documentId, populate });

  let catDocId: Data.DocumentID;
  let firstArtDocId: Data.DocumentID;
  let secondArtDocId: Data.DocumentID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdTypes = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: CAT_UID,
          displayName: 'Bi Cat',
          singularName: 'bicat',
          pluralName: 'bicats',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [{ action: 'create', name: 'name', properties: { type: 'string' } }],
        },
        {
          action: 'create',
          uid: ART_UID,
          displayName: 'Bi Art',
          singularName: 'biart',
          pluralName: 'biarts',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: artAttributes('create'),
        },
      ],
      components: [],
    });
    expect(createdTypes.statusCode).toBe(200);
    await restart(previousBootId);

    const cat = await documents<Linked>(ctx.server, CAT_UID, 'create', { data: { name: 'Cat' } });
    catDocId = cat.documentId;

    const first = await documents<Linked>(ctx.server, ART_UID, 'create', {
      data: { name: 'First', cats: [catDocId], lead: catDocId, feature: catDocId },
    });
    firstArtDocId = first.documentId;

    const second = await documents<Linked>(ctx.server, ART_UID, 'create', {
      data: { name: 'Second', related: [firstArtDocId] },
    });
    secondArtDocId = second.documentId;
  });

  test('renaming the owning side of a many-to-many keeps the links', async () => {
    names.cats = 'categories';
    const previousBootId = await bootId(ctx.server);
    const res = await updateArt([{ oldName: 'cats', newName: 'categories' }]);
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    expect((await loadedContentType(ART_UID)).attributes.categories).toMatchObject({
      inversedBy: 'arts',
    });
    const art = await findOne<{ categories: Linked[] }>(ART_UID, firstArtDocId, ['categories']);
    expect(art.categories.map((c) => c.documentId)).toEqual([catDocId]);
    const cat = await findOne<{ arts: Linked[] }>(CAT_UID, catDocId, ['arts']);
    expect(cat.arts.map((a) => a.documentId)).toEqual([firstArtDocId]);
  });

  test('renaming the inverse side of a many-to-many keeps it inverse and keeps the links', async () => {
    const joinTable = await joinTableOf(ART_UID, 'categories');

    names.arts = 'articles';
    const previousBootId = await bootId(ctx.server);
    const res = await updateCat([{ oldName: 'arts', newName: 'articles' }]);
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const catType = await loadedContentType(CAT_UID);
    expect(catType.attributes.articles).toMatchObject({
      mappedBy: 'categories',
    });
    expect(catType.attributes.articles).not.toHaveProperty('inversedBy');
    expect((await loadedContentType(ART_UID)).attributes.categories).toMatchObject({
      inversedBy: 'articles',
    });
    // Still owned by the article side: same join table.
    expect(await joinTableOf(ART_UID, 'categories')).toBe(joinTable);

    const cat = await findOne<{ articles: Linked[] }>(CAT_UID, catDocId, ['articles']);
    expect(cat.articles.map((a) => a.documentId)).toEqual([firstArtDocId]);
    const art = await findOne<{ categories: Linked[] }>(ART_UID, firstArtDocId, ['categories']);
    expect(art.categories.map((c) => c.documentId)).toEqual([catDocId]);
  });

  test('renaming a side of a self-referencing many-to-many keeps the links', async () => {
    names.related = 'linked';
    const previousBootId = await bootId(ctx.server);
    const res = await updateArt([{ oldName: 'related', newName: 'linked' }]);
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const second = await findOne<{ linked: Linked[] }>(ART_UID, secondArtDocId, ['linked']);
    expect(second.linked.map((a) => a.documentId)).toEqual([firstArtDocId]);
    const first = await findOne<{ relatedBy: Linked[] }>(ART_UID, firstArtDocId, ['relatedBy']);
    expect(first.relatedBy.map((a) => a.documentId)).toEqual([secondArtDocId]);
  });

  test('renaming many-to-one and one-to-one owners keeps the links', async () => {
    names.lead = 'mainCat';
    names.feature = 'highlight';
    const previousBootId = await bootId(ctx.server);
    const res = await updateArt([
      { oldName: 'lead', newName: 'mainCat' },
      { oldName: 'feature', newName: 'highlight' },
    ]);
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const art = await findOne<{ mainCat: Linked; highlight: Linked }>(ART_UID, firstArtDocId, [
      'mainCat',
      'highlight',
    ]);
    expect(art.mainCat.documentId).toBe(catDocId);
    expect(art.highlight.documentId).toBe(catDocId);

    const cat = await findOne<{ leadArts: Linked[]; featuredIn: Linked }>(CAT_UID, catDocId, [
      'leadArts',
      'featuredIn',
    ]);
    expect(cat.leadArts.map((a) => a.documentId)).toEqual([firstArtDocId]);
    expect(cat.featuredIn.documentId).toBe(firstArtDocId);
  });
});

describe('Content Type Builder - relation renames that reuse a join table name', () => {
  // A renamed join table used to keep indexes named after its old name on
  // SQLite/MySQL (and the FK index on Postgres). Creating a table with the old
  // name again then failed on every boot with "index … already exists".
  const TAG_UID: UID.ContentType = 'api::reusetag.reusetag';
  const OWNER_UID: UID.ContentType = 'api::reuseowner.reuseowner';

  const m2m = { type: 'relation', relation: 'manyToMany', target: TAG_UID };

  const updateOwner = ({
    renames,
    attributes,
  }: {
    renames: { oldName: string; newName: string }[];
    attributes: Record<string, unknown>[];
  }) =>
    updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: OWNER_UID,
          displayName: 'Reuse Owner',
          draftAndPublish: false,
          renames,
          attributes: [
            { action: 'update', name: 'name', properties: { type: 'string' } },
            ...attributes,
          ],
        },
      ],
      components: [],
    });

  const linkedTags = async (documentId: Data.DocumentID, attribute: string) => {
    const owner = await documents<Record<string, { name: string }[]>>(
      ctx.server,
      OWNER_UID,
      'findOne',
      { documentId, populate: [attribute] }
    );
    return owner[attribute].map((tag) => tag.name).sort();
  };

  let ownerDocId: Data.DocumentID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdTypes = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: TAG_UID,
          displayName: 'Reuse Tag',
          singularName: 'reusetag',
          pluralName: 'reusetags',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [{ action: 'create', name: 'name', properties: { type: 'string' } }],
        },
        {
          action: 'create',
          uid: OWNER_UID,
          displayName: 'Reuse Owner',
          singularName: 'reuseowner',
          pluralName: 'reuseowners',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'name', properties: { type: 'string' } },
            { action: 'create', name: 'first', properties: m2m },
            { action: 'create', name: 'second', properties: m2m },
          ],
        },
      ],
      components: [],
    });
    expect(createdTypes.statusCode).toBe(200);
    await restart(previousBootId);

    const red = await documents<Linked>(ctx.server, TAG_UID, 'create', { data: { name: 'red' } });
    const blue = await documents<Linked>(ctx.server, TAG_UID, 'create', { data: { name: 'blue' } });
    const owner = await documents<Linked>(ctx.server, OWNER_UID, 'create', {
      data: { name: 'Owner', first: [red.documentId], second: [blue.documentId] },
    });
    ownerDocId = owner.documentId;
  });

  test('swapping two relations in one save survives two restarts', async () => {
    const previousBootId = await bootId(ctx.server);
    const res = await updateOwner({
      renames: [
        { oldName: 'first', newName: 'tmp' },
        { oldName: 'second', newName: 'first' },
        { oldName: 'tmp', newName: 'second' },
      ],
      attributes: [
        { action: 'update', name: 'first', properties: m2m },
        { action: 'update', name: 'second', properties: m2m },
      ],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);
    // The second boot is where stale index names used to crash.
    await restartServer();

    expect(await linkedTags(ownerDocId, 'first')).toEqual(['blue']);
    expect(await linkedTags(ownerDocId, 'second')).toEqual(['red']);
  });

  test('renaming a relation, then re-adding its old name in a second save, survives two restarts', async () => {
    const renamedBootId = await bootId(ctx.server);
    const renamed = await updateOwner({
      renames: [{ oldName: 'first', newName: 'third' }],
      attributes: [
        { action: 'update', name: 'third', properties: m2m },
        { action: 'update', name: 'second', properties: m2m },
      ],
    });
    expect(renamed.statusCode).toBe(200);
    await restart(renamedBootId);

    const readdedBootId = await bootId(ctx.server);
    const readded = await updateOwner({
      renames: [],
      attributes: [
        { action: 'update', name: 'third', properties: m2m },
        { action: 'update', name: 'second', properties: m2m },
        { action: 'create', name: 'first', properties: m2m },
      ],
    });
    expect(readded.statusCode).toBe(200);

    await restart(readdedBootId);
    await restartServer();

    expect(await linkedTags(ownerDocId, 'third')).toEqual(['blue']);
    expect(await linkedTags(ownerDocId, 'first')).toEqual([]);
  });
});

describe('Content Type Builder - rename keeps admin field permissions', () => {
  const COMP_UID: UID.Component = 'default.perm-hero';
  const PERM_UID: UID.ContentType = 'api::permart.permart';
  const READ_ACTION = 'plugin::content-manager.explorer.read';

  let roleId: Data.ID;
  let permissionId: Data.ID;

  const findPermission = () =>
    queryDb<{ properties: { fields: string[] } }>(ctx.server, 'admin::permission', 'findOne', {
      where: { id: permissionId },
    });

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdTypes = await updateSchema({
      components: [
        {
          action: 'create',
          uid: COMP_UID,
          category: 'default',
          displayName: 'Perm Hero',
          icon: 'apps',
          attributes: [{ action: 'create', name: 'caption', properties: { type: 'string' } }],
        },
      ],
      contentTypes: [
        {
          action: 'create',
          uid: PERM_UID,
          displayName: 'Perm Art',
          singularName: 'permart',
          pluralName: 'permarts',
          kind: 'collectionType',
          draftAndPublish: false,
          attributes: [
            { action: 'create', name: 'title', properties: { type: 'string' } },
            { action: 'create', name: 'body', properties: { type: 'text' } },
            {
              action: 'create',
              name: 'hero',
              properties: { type: 'component', component: COMP_UID, repeatable: false },
            },
          ],
        },
      ],
    });
    expect(createdTypes.statusCode).toBe(200);
    await restart(previousBootId);

    const role = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'create', {
      data: { name: 'Rename Perm Role', code: 'rename-perm-role', description: 'rename test' },
    });
    roleId = role.id;

    const permission = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::permission', 'create', {
      data: {
        action: READ_ACTION,
        subject: PERM_UID,
        properties: { fields: ['title', 'body', 'hero.caption'] },
        conditions: [],
        role: roleId,
      },
    });
    permissionId = permission.id;
  });

  test('a role keeps read access to renamed fields, including component fields', async () => {
    const migrationFilesBefore = listRenameMigrationFiles();
    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: PERM_UID,
          displayName: 'Perm Art',
          draftAndPublish: false,
          renames: [{ oldName: 'title', newName: 'heading' }],
          attributes: [
            { action: 'update', name: 'heading', properties: { type: 'string' } },
            { action: 'update', name: 'body', properties: { type: 'text' } },
            {
              action: 'update',
              name: 'hero',
              properties: { type: 'component', component: COMP_UID, repeatable: false },
            },
          ],
        },
      ],
      components: [
        {
          action: 'update',
          uid: COMP_UID,
          category: 'default',
          displayName: 'Perm Hero',
          icon: 'apps',
          renames: [{ oldName: 'caption', newName: 'label' }],
          attributes: [{ action: 'update', name: 'label', properties: { type: 'string' } }],
        },
      ],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const migrationFiles = listRenameMigrationFiles().filter(
      (file) => !migrationFilesBefore.includes(file)
    );
    expect(migrationFiles).toHaveLength(1);
    const migration = await fs.promises.readFile(`${migrationsDir}/${migrationFiles[0]}`, 'utf8');
    expect(migration).toContain('db.schema.applyAttributeRenames(knex');

    // The boot cleanup ran after the migration and kept the renamed paths.
    const permission = await findPermission();
    expect([...permission.properties.fields].sort()).toEqual(['body', 'heading', 'hero.label']);
  });
});

describe('Content Type Builder - rename:field service', () => {
  // `strapi rename:field` calls this service; it rebuilds the update payload from
  // the formatted schema, so the payload must pass the admin's validation.
  const CLI_UID: UID.ContentType = 'api::cli-rename.cli-rename';

  const renameField = (oldName: string, newName: string) =>
    runInServer(ctx.server, SCRIPT, 'renameField', { uid: CLI_UID, oldName, newName });

  let docId: Data.DocumentID;

  beforeAll(async () => {
    const previousBootId = await bootId(ctx.server);
    const createdType = await updateSchema({
      contentTypes: [
        {
          action: 'create',
          uid: CLI_UID,
          displayName: 'Cli Rename',
          singularName: 'cli-rename',
          pluralName: 'cli-renames',
          kind: 'collectionType',
          draftAndPublish: true,
          attributes: [
            { action: 'create', name: 'title', properties: { type: 'string', required: true } },
            {
              action: 'create',
              name: 'kind',
              properties: { type: 'enumeration', enum: ['a', 'b'], default: 'a' },
            },
            {
              action: 'create',
              name: 'details',
              properties: {
                type: 'text',
                conditions: { visible: { '==': [{ var: 'kind' }, 'b'] } },
              },
            },
            {
              action: 'create',
              name: 'parent',
              properties: {
                type: 'relation',
                relation: 'manyToOne',
                target: CLI_UID,
                targetAttribute: 'children',
              },
            },
          ],
        },
      ],
      components: [],
    });
    expect(createdType.statusCode).toBe(200);
    await restart(previousBootId);

    const entry = await documents<Linked>(ctx.server, CLI_UID, 'create', {
      data: { title: 'Hello' },
    });
    docId = entry.documentId;
  });

  afterAll(async () => {
    await setRenameMigrations('prompt-before-save');
  });

  test('renames a field and writes the migration', async () => {
    const previousBootId = await bootId(ctx.server);
    await renameField('title', 'heading');

    await restart(previousBootId);

    const entry = await documents<{ heading: string }>(ctx.server, CLI_UID, 'findOne', {
      documentId: docId,
    });
    expect(entry.heading).toBe('Hello');
    expect((await loadedContentType(CLI_UID)).attributes.parent).toMatchObject({
      inversedBy: 'children',
    });
  });

  test('points the conditions that reference the renamed field at its new name', async () => {
    const previousBootId = await bootId(ctx.server);
    await renameField('kind', 'category');

    await restart(previousBootId);

    expect((await loadedContentType(CLI_UID)).attributes.details.conditions).toEqual({
      visible: { '==': [{ var: 'category' }, 'b'] },
    });
  });

  test('refuses system attributes and disabled rename migrations before touching the schema', async () => {
    const files = listRenameMigrationFiles();

    await expect(renameField('publishedAt', 'releasedAt')).rejects.toThrow();

    await setRenameMigrations('never');
    await expect(renameField('heading', 'headline')).rejects.toThrow(/never/);

    expect(listRenameMigrationFiles()).toEqual(files);
    expect((await loadedContentType(CLI_UID)).attributes).toHaveProperty('heading');
  });
});

describe('Content Type Builder - legacy status field rename', () => {
  // `status` is reserved when draft and publish is enabled; a hand-written or
  // v4-era schema can still carry it when draft and publish is off.
  beforeAll(async () => {
    await queryDb(ctx.server, STATUS_UID, 'create', {
      data: { documentId: 'status-rename-doc', title: 'Hello', status: 'active' },
    });
  });

  test('renaming status away while enabling draft and publish keeps its data', async () => {
    const previousBootId = await bootId(ctx.server);
    const res = await updateSchema({
      contentTypes: [
        {
          action: 'update',
          uid: STATUS_UID,
          displayName: 'Status Rename',
          draftAndPublish: true,
          renames: [{ oldName: 'status', newName: 'state' }],
          attributes: [
            { action: 'update', name: 'title', properties: { type: 'string' } },
            { action: 'update', name: 'state', properties: { type: 'string' } },
          ],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await restart(previousBootId);

    const contentType = await loadedContentType(STATUS_UID);
    expect(contentType.options.draftAndPublish).toBe(true);
    expect(contentType.attributes).not.toHaveProperty('status');

    const rows = await queryDb<Record<string, unknown>[]>(ctx.server, STATUS_UID, 'findMany', {
      select: ['title', 'state'],
    });
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach((row) => expect(row).toMatchObject({ title: 'Hello', state: 'active' }));
  });
});
