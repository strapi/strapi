/**
 * Regression coverage for single (and multiple) media connect/disconnect deltas
 * (https://github.com/strapi/strapi/pull/27116). Media must honour
 * `{ connect | disconnect }` delta payloads instead of treating them as a full replace.
 *
 * Three pre-existing defects are fixed and exercised here (all in the media morph path of
 * `packages/core/database/src/entity-manager/index.ts`):
 *
 *   A. Empty delta wiped the field. `{ connect: [] }` / `{ disconnect: [] }` (a no-op)
 *      fell through a content-based gate to the unconditional delete-all → the field emptied.
 *      Now gated on payload *shape* (`has('set', …)`), so an empty delta is a no-op.
 *
 *   B. `{ connect: [B] }` on a populated single media appended a hidden stale join row —
 *      A stayed observable (ascending order + `_.first`), B became a phantom row. Now single
 *      media is last-wins: the connect deletes existing rows and inserts exactly one row.
 *
 *   C. Create-with-connect attached nothing (the create branch consumed only `set`). Now a
 *      connect at create is treated as a set (nothing to delta against).
 *
 * The raw join-row count is asserted directly on the file's `related` morph join table so
 * that phantom rows (defect B) are caught — the populated read alone would hide them. No route
 * exposes those rows: the knex reads and writes run in the server (`server/media-delta-payloads.js`),
 * and the query engine cases go through `queryDb`.
 */

import fs from 'node:fs';
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const singleMediaCT = {
  displayName: 'delta-single',
  singularName: 'delta-single',
  pluralName: 'delta-singles',
  draftAndPublish: false,
  attributes: {
    cover: { type: 'media', multiple: false, required: false },
    // A second single-media field to prove field-scoped deletes never clobber siblings.
    thumbnail: { type: 'media', multiple: false, required: false },
  },
};

const multipleMediaCT = {
  displayName: 'delta-multiple',
  singularName: 'delta-multiple',
  pluralName: 'delta-multiples',
  draftAndPublish: false,
  attributes: {
    gallery: { type: 'media', multiple: true, required: false },
  },
};

// A plain oneToOne relation used to prove the media morph path behaves identically to a
// real relation for the same delta/replace payload shapes (media matches relation semantics).
const relationTargetCT = {
  displayName: 'delta-target',
  singularName: 'delta-target',
  pluralName: 'delta-targets',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
  },
};

const relationHolderCT = {
  displayName: 'delta-holder',
  singularName: 'delta-holder',
  pluralName: 'delta-holders',
  draftAndPublish: false,
  attributes: {
    pick: { type: 'relation', relation: 'oneToOne', target: 'api::delta-target.delta-target' },
    tags: { type: 'relation', relation: 'manyToMany', target: 'api::delta-target.delta-target' },
  },
};

// Single media nested in a component. `singleRow` is copied onto the component
// model, so a connect here must still leave one physical join row.
const coverComponent = {
  uid: 'default.delta-cover',
  displayName: 'delta-cover',
  attributes: {
    media: { type: 'media', multiple: false, required: false },
  },
};

const componentHolderCT = {
  displayName: 'delta-component-holder',
  singularName: 'delta-component-holder',
  pluralName: 'delta-component-holders',
  draftAndPublish: false,
  attributes: {
    block: {
      type: 'component',
      component: 'default.delta-cover',
      repeatable: false,
    },
  },
};

const dpSingleCT = {
  displayName: 'delta-dp-single',
  singularName: 'delta-dp-single',
  pluralName: 'delta-dp-singles',
  draftAndPublish: true,
  attributes: {
    cover: { type: 'media', multiple: false, required: false },
  },
};

// A *non-media* polymorphic pair. `morphOne` is a generic inverse polymorphic relation,
// not a media marker: media merely happens to be modelled as morphOne/morphMany against
// `plugin::upload.file`. These types prove the single-media last-wins truncation never
// reaches a user-authored morphOne (which must keep every row written for it).
const morphTargetCT = {
  displayName: 'delta-morph-target',
  singularName: 'delta-morph-target',
  pluralName: 'delta-morph-targets',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    // morphToMany (join-table backed), mirroring how `plugin::upload.file.related` is
    // modelled. This is the branch the single-media last-wins truncation lives in; a
    // morphToOne target would be an FK column and never reach it.
    holder: { type: 'relation', relation: 'morphToMany' },
  },
};

const morphHolderCT = {
  displayName: 'delta-morph-holder',
  singularName: 'delta-morph-holder',
  pluralName: 'delta-morph-holders',
  draftAndPublish: false,
  attributes: {
    tagged: {
      type: 'relation',
      relation: 'morphOne',
      target: 'api::delta-morph-target.delta-morph-target',
      morphBy: 'holder',
    },
  },
};

const SINGLE_UID: UID.ContentType = 'api::delta-single.delta-single';
const MULTIPLE_UID: UID.ContentType = 'api::delta-multiple.delta-multiple';
const TARGET_UID: UID.ContentType = 'api::delta-target.delta-target';
const HOLDER_UID: UID.ContentType = 'api::delta-holder.delta-holder';
const MORPH_TARGET_UID: UID.ContentType = 'api::delta-morph-target.delta-morph-target';
const MORPH_HOLDER_UID: UID.ContentType = 'api::delta-morph-holder.delta-morph-holder';
const COMP_UID: UID.ContentType = 'api::delta-component-holder.delta-component-holder';
const DP_UID: UID.ContentType = 'api::delta-dp-single.delta-dp-single';
const COVER_COMPONENT_UID: UID.Component = 'default.delta-cover';
const FILE_UID: UID.ContentType = 'plugin::upload.file';

const createEntry = (
  uid: UID.ContentType,
  body: Record<string, unknown> = {},
  qs: Record<string, unknown> = {}
) => rq.post(`/content-manager/collection-types/${uid}`, { body, qs });

const updateEntry = (
  uid: UID.ContentType,
  documentId: Data.DocumentID,
  body: Record<string, unknown> = {},
  qs: Record<string, unknown> = {}
) => rq.put(`/content-manager/collection-types/${uid}/${documentId}`, { body, qs });

const getEntry = (uid: UID.ContentType, documentId: Data.DocumentID, populate: string[]) =>
  rq.get(`/content-manager/collection-types/${uid}/${documentId}`, { qs: { populate } });

const uploadImg = () => {
  const formData = new FormData();
  formData.append(
    'files',
    new Blob([fs.readFileSync(path.join(__dirname, '../fixtures/rec.jpg'))], {
      type: 'image/jpeg',
    }),
    'rec.jpg'
  );

  return rq({
    method: 'POST',
    url: '/upload',
    formData,
  });
};

/** The names of a join table, as the server script reads them from the metadata. */
interface JoinTable {
  name: string;
  joinColumn: { name: string };
}

interface MorphJoinTable extends JoinTable {
  morphColumn: { idColumn: { name: string }; typeColumn: { name: string } };
}

type JoinRow = Record<string, unknown>;

// `strapi.db.metadata.get(uid).attributes[attribute]` of the old test, in the server: the
// names of its join table only.
const getAttributeMetadata = <T extends JoinTable = JoinTable>(
  uid: UID.Schema,
  attribute: string
) =>
  runInServer<{ joinTable: T }>(ctx.server, 'media-delta-payloads', 'attribute', {
    uid,
    attribute,
  });

// `strapi.db.getConnection(table)` of the old test, in the server: its reads and inserts.
const getConnection = (table: string) => ({
  where: (where: JoinRow) =>
    runInServer<JoinRow[]>(ctx.server, 'media-delta-payloads', 'rows', { table, where }),
  insert: (row: JoinRow) =>
    runInServer(ctx.server, 'media-delta-payloads', 'insert', { table, row }),
});

// Resolve the file's `related` morph join table (name + columns) from metadata so the raw
// row-count query is dialect-agnostic (physical column names are convention-derived).
const morphJoinInfo = async () => {
  const { joinTable } = await getAttributeMetadata<MorphJoinTable>(FILE_UID, 'related');
  return {
    tableName: joinTable.name,
    joinColumn: joinTable.joinColumn.name, // file id column
    idColumn: joinTable.morphColumn.idColumn.name, // related entry id
    typeColumn: joinTable.morphColumn.typeColumn.name, // related entry uid
  };
};

// Count physical join rows attaching files to a given entry id / field. This is the ground
// truth that exposes phantom rows a populated read would hide.
const countJoinRows = async (entryId: Data.ID, field: string, typeUid: UID.Schema = SINGLE_UID) => {
  const { tableName, idColumn, typeColumn } = await morphJoinInfo();
  const rows = await getConnection(tableName).where({
    [idColumn]: entryId,
    [typeColumn]: typeUid,
    field,
  });
  return rows.length;
};

const countGalleryRows = async (entryId: Data.ID) => {
  const { tableName, idColumn, typeColumn } = await morphJoinInfo();
  const rows = await getConnection(tableName).where({
    [idColumn]: entryId,
    [typeColumn]: MULTIPLE_UID,
    field: 'gallery',
  });
  return rows.length;
};

describe('media connect/disconnect delta payloads', () => {
  let fileA: Data.ID;
  let fileB: Data.ID;
  let fileC: Data.ID;

  let targetA: Data.DocumentID;
  let targetB: Data.DocumentID;
  let targetC: Data.DocumentID;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-media-media-delta-payloads',
      scaffold(app) {
        scaffoldComponent(app, coverComponent);
        scaffoldContentType(app, singleMediaCT);
        scaffoldContentType(app, multipleMediaCT);
        scaffoldContentType(app, relationTargetCT);
        scaffoldContentType(app, relationHolderCT);
        scaffoldContentType(app, morphTargetCT);
        scaffoldContentType(app, morphHolderCT);
        scaffoldContentType(app, componentHolderCT);
        scaffoldContentType(app, dpSingleCT);
        scaffoldServerScript(app, path.join(__dirname, 'server/media-delta-payloads.js'));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    const [a, b, c] = await Promise.all([uploadImg(), uploadImg(), uploadImg()]);
    expect([a, b, c].map((res) => res.statusCode)).toEqual([201, 201, 201]);
    fileA = a.body[0].id;
    fileB = b.body[0].id;
    fileC = c.body[0].id;

    const [ta, tb, tc] = await Promise.all([
      createEntry(TARGET_UID, { label: 'A' }),
      createEntry(TARGET_UID, { label: 'B' }),
      createEntry(TARGET_UID, { label: 'C' }),
    ]);
    expect([ta, tb, tc].map((res) => res.statusCode)).toEqual([201, 201, 201]);
    targetA = ta.body.data.documentId;
    targetB = tb.body.data.documentId;
    targetC = tc.body.data.documentId;
  });

  afterAll(stopAllServers);

  // Create a single-media entry with `cover` = fileA and return its numeric + document ids.
  const createWithCover = async () => {
    const res = await createEntry(SINGLE_UID, { cover: fileA }, { populate: ['cover'] });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.cover.id).toBe(fileA);
    return { id: res.body.data.id, documentId: res.body.data.documentId };
  };

  const readCover = async (documentId: Data.DocumentID) => {
    const res = await getEntry(SINGLE_UID, documentId, ['cover']);
    expect(res.statusCode).toBe(200);
    return res.body.data.cover;
  };

  describe('Single media — defect A (empty delta is a no-op)', () => {
    test('{ connect: [] } preserves the attached file', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { connect: [] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover).not.toBe(null);
      expect(cover.id).toBe(fileA);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('{ disconnect: [] } preserves the attached file', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { disconnect: [] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover?.id).toBe(fileA);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('{ connect: [], disconnect: [] } (CM untouched shape) preserves the attached file', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { connect: [], disconnect: [] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover?.id).toBe(fileA);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });
  });

  describe('Single media — defect B (connect is last-wins, exactly one row)', () => {
    test('{ connect: [B] } on a populated cover attaches B, removes A, one row', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { connect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover.id).toBe(fileB);
      // The observable value is B AND there is no phantom row for A.
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('{ connect: [B, C] } is last-wins → C attached, one row', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { connect: [fileB, fileC] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover.id).toBe(fileC);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('same id in connect and disconnect → connect wins (file attached)', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { connect: [fileB], disconnect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover.id).toBe(fileB);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });
  });

  describe('Single media — true delta disconnect', () => {
    test('{ disconnect: [B] } when B is not attached preserves A', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { disconnect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover?.id).toBe(fileA);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('{ disconnect: [A] } empties the cover', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { disconnect: [fileA] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);

      const cover = await readCover(documentId);
      expect(cover).toBe(null);
      expect(await countJoinRows(id, 'cover')).toBe(0);
    });
  });

  describe('Single media — replace shapes unchanged (admin-panel path)', () => {
    test('{ set: [B] } replaces A with B', async () => {
      const { documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { set: [fileB] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);
      expect((await readCover(documentId)).id).toBe(fileB);
    });

    test('scalar id B replaces A with B', async () => {
      const { documentId } = await createWithCover();

      const update = await updateEntry(SINGLE_UID, documentId, { cover: fileB }, {});
      expect(update.statusCode).toBe(200);
      expect((await readCover(documentId)).id).toBe(fileB);
    });

    test('array [B] replaces A with B', async () => {
      const { documentId } = await createWithCover();

      const update = await updateEntry(SINGLE_UID, documentId, { cover: [fileB] }, {});
      expect(update.statusCode).toBe(200);
      expect((await readCover(documentId)).id).toBe(fileB);
    });

    test('null empties the cover', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(SINGLE_UID, documentId, { cover: null }, {});
      expect(update.statusCode).toBe(200);
      expect(await readCover(documentId)).toBe(null);
      expect(await countJoinRows(id, 'cover')).toBe(0);
    });

    test('{ set: [] } empties the cover', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(SINGLE_UID, documentId, { cover: { set: [] } }, {});
      expect(update.statusCode).toBe(200);
      expect(await readCover(documentId)).toBe(null);
      expect(await countJoinRows(id, 'cover')).toBe(0);
    });

    test('{ set: [B, C] } is last-wins → C attached, one row', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { set: [fileB, fileC] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);
      expect((await readCover(documentId)).id).toBe(fileC);
      // No phantom row for B — single media holds exactly one physical row.
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('array [B, C] is last-wins → C attached, one row', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: [fileB, fileC] },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);
      expect((await readCover(documentId)).id).toBe(fileC);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });
  });

  describe('Single media — field scoping', () => {
    test('updating cover never touches thumbnail rows', async () => {
      const creation = await createEntry(
        SINGLE_UID,
        { cover: fileA, thumbnail: fileC },
        { populate: ['cover', 'thumbnail'] }
      );
      expect(creation.statusCode).toBe(201);
      const { id, documentId } = creation.body.data;

      // Replace cover via a connect delta.
      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { connect: [fileB] } },
        { populate: ['cover', 'thumbnail'] }
      );
      expect(update.statusCode).toBe(200);

      const res = await getEntry(SINGLE_UID, documentId, ['cover', 'thumbnail']);
      expect(res.body.data.cover.id).toBe(fileB);
      expect(res.body.data.thumbnail.id).toBe(fileC);
      expect(await countJoinRows(id, 'cover')).toBe(1);
      expect(await countJoinRows(id, 'thumbnail')).toBe(1);
    });
  });

  describe('Single media — defect C (create with connect)', () => {
    test('create with { connect: [B] } attaches B', async () => {
      const res = await createEntry(
        SINGLE_UID,
        { cover: { connect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.data.cover.id).toBe(fileB);
      expect(await countJoinRows(res.body.data.id, 'cover')).toBe(1);
    });

    test('create with { connect: [B, C] } is last-wins → C attached, one row', async () => {
      const res = await createEntry(
        SINGLE_UID,
        { cover: { connect: [fileB, fileC] } },
        { populate: ['cover'] }
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.data.cover.id).toBe(fileC);
      expect(await countJoinRows(res.body.data.id, 'cover')).toBe(1);
    });

    test('create with { set: [B, C] } is last-wins → C attached, one row', async () => {
      const res = await createEntry(
        SINGLE_UID,
        { cover: { set: [fileB, fileC] } },
        { populate: ['cover'] }
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.data.cover.id).toBe(fileC);
      expect(await countJoinRows(res.body.data.id, 'cover')).toBe(1);
    });
  });

  describe('Multiple media', () => {
    const createGallery = async (files: Data.ID[]) => {
      const res = await createEntry(MULTIPLE_UID, { gallery: files }, { populate: ['gallery'] });
      expect(res.statusCode).toBe(201);
      return { id: res.body.data.id, documentId: res.body.data.documentId };
    };

    const readGalleryIds = async (documentId: Data.DocumentID) => {
      const res = await getEntry(MULTIPLE_UID, documentId, ['gallery']);
      expect(res.statusCode).toBe(200);
      return res.body.data.gallery.map((f: { id: Data.ID }) => f.id);
    };

    test('empty delta is a no-op', async () => {
      const { id, documentId } = await createGallery([fileA]);

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { connect: [], disconnect: [] } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);
      expect(await readGalleryIds(documentId)).toEqual([fileA]);
      expect(await countGalleryRows(id)).toBe(1);
    });

    test('connect appends without wiping', async () => {
      const { id, documentId } = await createGallery([fileA]);

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { connect: [fileB] } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);
      expect(await readGalleryIds(documentId)).toEqual(expect.arrayContaining([fileA, fileB]));
      expect(await countGalleryRows(id)).toBe(2);
    });

    test('disconnect removes only the listed file', async () => {
      const { id, documentId } = await createGallery([fileA, fileB]);

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { disconnect: [fileA] } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);
      expect(await readGalleryIds(documentId)).toEqual([fileB]);
      expect(await countGalleryRows(id)).toBe(1);
    });

    test('set replaces the whole gallery', async () => {
      const { id, documentId } = await createGallery([fileA, fileB]);

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { set: [fileC] } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);
      expect(await readGalleryIds(documentId)).toEqual([fileC]);
      expect(await countGalleryRows(id)).toBe(1);
    });

    test('create with { connect: [A, B] } attaches both', async () => {
      const res = await createEntry(
        MULTIPLE_UID,
        { gallery: { connect: [fileA, fileB] } },
        { populate: ['gallery'] }
      );
      expect(res.statusCode).toBe(201);
      const ids = res.body.data.gallery.map((f: { id: Data.ID }) => f.id);
      expect(ids).toEqual(expect.arrayContaining([fileA, fileB]));
      expect(await countGalleryRows(res.body.data.id)).toBe(2);
    });
  });

  // Parity: the same payload shapes on a real oneToOne relation must behave identically to
  // single media. This exercises an actual relation (`pick`) — it is the executable form of
  // media now matches relation semantics for the same payload shapes. The CM write
  // endpoints return a xToOne relation as a `{ count }` object, so the attached value is read
  // back through the dedicated relations endpoint instead of the create/update response.
  describe('oneToOne relation parity', () => {
    // Returns the documentId of the single related entry, or null when the relation is empty.
    const readPickId = async (documentId: Data.DocumentID) => {
      const res = await rq.get(`/content-manager/relations/${HOLDER_UID}/${documentId}/pick`);
      expect(res.statusCode).toBe(200);
      return res.body.results[0]?.documentId ?? null;
    };

    const createWithPick = async () => {
      const res = await createEntry(HOLDER_UID, { pick: { connect: [{ documentId: targetA }] } });
      expect(res.statusCode).toBe(201);
      const { documentId } = res.body.data;
      expect(await readPickId(documentId)).toBe(targetA);
      return documentId;
    };

    test('{ connect: [] } on a populated relation is a no-op (matches single media)', async () => {
      const documentId = await createWithPick();
      const update = await updateEntry(HOLDER_UID, documentId, { pick: { connect: [] } });
      expect(update.statusCode).toBe(200);
      expect(await readPickId(documentId)).toBe(targetA);
    });

    test('{ connect: [B] } on a populated relation attaches B (matches single media)', async () => {
      const documentId = await createWithPick();
      const update = await updateEntry(HOLDER_UID, documentId, {
        pick: { connect: [{ documentId: targetB }] },
      });
      expect(update.statusCode).toBe(200);
      expect(await readPickId(documentId)).toBe(targetB);
    });

    test('{ set: [B, C] } on a relation is last-wins → C attached (matches single media)', async () => {
      const documentId = await createWithPick();
      const update = await updateEntry(HOLDER_UID, documentId, {
        pick: { set: [{ documentId: targetB }, { documentId: targetC }] },
      });
      expect(update.statusCode).toBe(200);
      expect(await readPickId(documentId)).toBe(targetC);
    });
  });

  describe('{ set: null } is left as released', () => {
    // This PR does not decide what `{ set: null }` means. `toAssocs` still drops a null
    // `set` (truthiness check), so on media the payload reaches the morph branch as an
    // empty delta and a guard in `updateRelations` keeps the released outcome: a bare
    // null set clears a media field, a null set beside a connect/disconnect runs the
    // delta, and on a regular relation a bare null set changes nothing. Issue #27432 owns
    // the unified semantics; these cases only make sure the empty-delta no-op fix above
    // cannot change today's behaviour by accident.
    const readRelationDocumentIds = async (field: string, documentId: Data.DocumentID) => {
      const res = await rq.get(`/content-manager/relations/${HOLDER_UID}/${documentId}/${field}`);
      expect(res.statusCode).toBe(200);
      return (res.body.results ?? []).map((row: { documentId: Data.DocumentID }) => row.documentId);
    };

    const countLinks = async (attributeName: string, entryId: Data.ID) => {
      const attribute = await getAttributeMetadata(HOLDER_UID, attributeName);
      const { joinTable } = attribute;
      const rows = await getConnection(joinTable.name).where({
        [joinTable.joinColumn.name]: entryId,
      });
      return rows.length;
    };

    test('bare { set: null } still clears a single media (released behaviour)', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { set: null } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);
      expect(await readCover(documentId)).toBe(null);
      expect(await countJoinRows(id, 'cover')).toBe(0);
    });

    test('bare { set: null } still clears a multiple media (released behaviour)', async () => {
      const create = await createEntry(
        MULTIPLE_UID,
        { gallery: [fileA, fileB] },
        { populate: ['gallery'] }
      );
      expect(create.statusCode).toBe(201);
      const { id, documentId } = create.body.data;
      expect(await countGalleryRows(id)).toBe(2);

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { set: null } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);
      expect(await countGalleryRows(id)).toBe(0);
    });

    test('{ set: null, connect: [B] } on a single media runs the connect', async () => {
      const { id, documentId } = await createWithCover();

      const update = await updateEntry(
        SINGLE_UID,
        documentId,
        { cover: { set: null, connect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);
      expect((await readCover(documentId)).id).toBe(fileB);
      expect(await countJoinRows(id, 'cover')).toBe(1);
    });

    test('bare { set: null } on a oneToOne changes nothing (released behaviour)', async () => {
      const res = await createEntry(HOLDER_UID, {
        pick: { connect: [{ documentId: targetA }] },
      });
      expect(res.statusCode).toBe(201);
      const { id, documentId } = res.body.data;
      expect(await countLinks('pick', id)).toBe(1);

      const update = await updateEntry(HOLDER_UID, documentId, { pick: { set: null } });
      expect(update.statusCode).toBe(200);
      expect(await readRelationDocumentIds('pick', documentId)).toEqual([targetA]);
      expect(await countLinks('pick', id)).toBe(1);
    });

    test('bare { set: null } on a manyToMany changes nothing (released behaviour)', async () => {
      const res = await createEntry(HOLDER_UID, {
        tags: { connect: [{ documentId: targetA }, { documentId: targetB }] },
      });
      expect(res.statusCode).toBe(201);
      const { id, documentId } = res.body.data;
      expect(await countLinks('tags', id)).toBe(2);

      const update = await updateEntry(HOLDER_UID, documentId, { tags: { set: null } });
      expect(update.statusCode).toBe(200);
      expect(await readRelationDocumentIds('tags', documentId)).toEqual(
        expect.arrayContaining([targetA, targetB])
      );
      expect(await countLinks('tags', id)).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------
  // Review follow-ups (PR #27116)
  // ---------------------------------------------------------------------------

  describe('Non-media morphOne is never truncated', () => {
    // Last-wins truncation is gated on the `singleRow` flag, not on `relation === 'morphOne'`.
    // A user-authored morphOne must keep every row written for it — notably the draft +
    // published entity rows the Document Service expands one documentId into.
    //
    // Driven through the query engine because that is the layer the truncation lives in
    // (entity-manager), and the morphOne side is not writable through the content-manager
    // REST payloads used elsewhere in this file.
    // Join-table backed morph (same shape as `plugin::upload.file.related`), resolved
    // from metadata so physical names stay dialect-agnostic.
    const countMorphRows = async (holderId: Data.ID) => {
      const { joinTable } = await getAttributeMetadata<MorphJoinTable>(MORPH_TARGET_UID, 'holder');
      const rows = await getConnection(joinTable.name).where({
        [joinTable.morphColumn.idColumn.name]: holderId,
        [joinTable.morphColumn.typeColumn.name]: MORPH_HOLDER_UID,
      });
      return rows.length;
    };

    test('a morphOne set with two target rows keeps both (no slice to one)', async () => {
      const holder = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_HOLDER_UID, 'create', {
        data: {},
      });

      // Two distinct target rows, mirroring the draft+published pair the Document Service
      // expands a single documentId into for a non-D&P source pointing at a D&P model.
      const t1 = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_TARGET_UID, 'create', {
        data: { label: 'one' },
      });
      const t2 = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_TARGET_UID, 'create', {
        data: { label: 'two' },
      });

      // Write both through the morphOne side. This is a guard, not a regression test: the
      // join-table branch must reduce only `singleRow` morphOnes, never a generic morphOne.
      await queryDb(ctx.server, MORPH_HOLDER_UID, 'update', {
        where: { id: holder.id },
        data: { tagged: [t1.id, t2.id] },
      });

      // Both rows must survive: last-wins truncation is media-only.
      expect(await countMorphRows(holder.id)).toBe(2);
    });

    // The set-on-update case above only reaches the truncation check on the replace path.
    // Create and connect compute `isSingle` on their own branches.
    test('create with two target rows keeps both', async () => {
      const t1 = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_TARGET_UID, 'create', {
        data: { label: 'one' },
      });
      const t2 = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_TARGET_UID, 'create', {
        data: { label: 'two' },
      });

      const holder = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_HOLDER_UID, 'create', {
        data: { tagged: [t1.id, t2.id] },
      });

      expect(await countMorphRows(holder.id)).toBe(2);
    });

    test('connect of two target rows keeps both', async () => {
      const holder = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_HOLDER_UID, 'create', {
        data: {},
      });
      const t1 = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_TARGET_UID, 'create', {
        data: { label: 'one' },
      });
      const t2 = await queryDb<{ id: Data.ID }>(ctx.server, MORPH_TARGET_UID, 'create', {
        data: { label: 'two' },
      });

      await queryDb(ctx.server, MORPH_HOLDER_UID, 'update', {
        where: { id: holder.id },
        data: { tagged: { connect: [t1.id, t2.id] } },
      });

      expect(await countMorphRows(holder.id)).toBe(2);
    });
  });

  describe('Connect dedup — heterogeneous representations of one file', () => {
    // toIdArray dedups with uniqWith(isEqual) before scalar and object entries share a
    // shape, so `[B, { id: B }]` is still two entries. The morph join table has no
    // composite uniqueness guard. uniqBy('id') collapses them on the query-engine path.
    //
    // Content-manager writes go through the Document Service, which already gives both
    // forms `{ id }` before the entity manager, so the REST cases below stay green even
    // if that uniqBy is removed. The query-engine cases are the ones that lock it.
    test('create with { connect: [B, { id: B }] } on multiple media inserts one row', async () => {
      const create = await createEntry(
        MULTIPLE_UID,
        { gallery: { connect: [fileB, { id: fileB }] } },
        { populate: ['gallery'] }
      );
      expect(create.statusCode).toBe(201);
      const { id, documentId } = create.body.data;

      const read = await getEntry(MULTIPLE_UID, documentId, ['gallery']);
      expect(read.body.data.gallery.map((f: { id: Data.ID }) => f.id)).toEqual([fileB]);
      expect(await countGalleryRows(id)).toBe(1);
    });

    test('update with { connect: [B, { id: B }] } on multiple media inserts one row', async () => {
      const create = await createEntry(
        MULTIPLE_UID,
        { gallery: [fileA] },
        { populate: ['gallery'] }
      );
      expect(create.statusCode).toBe(201);
      const { id, documentId } = create.body.data;

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { connect: [fileB, { id: fileB }] } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);

      const read = await getEntry(MULTIPLE_UID, documentId, ['gallery']);
      expect(read.body.data.gallery.map((f: { id: Data.ID }) => f.id).sort()).toEqual(
        [fileA, fileB].sort()
      );
      expect(await countGalleryRows(id)).toBe(2);
    });

    test('{ set: [B, { id: B }] } on multiple media inserts one row', async () => {
      const create = await createEntry(
        MULTIPLE_UID,
        { gallery: [fileA] },
        { populate: ['gallery'] }
      );
      expect(create.statusCode).toBe(201);
      const { id, documentId } = create.body.data;

      const update = await updateEntry(
        MULTIPLE_UID,
        documentId,
        { gallery: { set: [fileB, { id: fileB }] } },
        { populate: ['gallery'] }
      );
      expect(update.statusCode).toBe(200);

      const read = await getEntry(MULTIPLE_UID, documentId, ['gallery']);
      expect(read.body.data.gallery.map((f: { id: Data.ID }) => f.id)).toEqual([fileB]);
      expect(await countGalleryRows(id)).toBe(1);
    });

    test('query engine create with connect [B, { id: B }] inserts one row', async () => {
      const created = await queryDb<{ id: Data.ID }>(ctx.server, MULTIPLE_UID, 'create', {
        data: { gallery: { connect: [fileB, { id: fileB }] } },
      });

      expect(await countGalleryRows(created.id)).toBe(1);
    });

    test('query engine update connect [B, { id: B }] inserts one row', async () => {
      const created = await queryDb<{ id: Data.ID }>(ctx.server, MULTIPLE_UID, 'create', {
        data: { gallery: [fileA] },
      });

      await queryDb(ctx.server, MULTIPLE_UID, 'update', {
        where: { id: created.id },
        data: { gallery: { connect: [fileB, { id: fileB }] } },
      });

      expect(await countGalleryRows(created.id)).toBe(2);
    });

    test('query engine set [B, { id: B }] inserts one row', async () => {
      const created = await queryDb<{ id: Data.ID }>(ctx.server, MULTIPLE_UID, 'create', {
        data: { gallery: [fileA] },
      });

      await queryDb(ctx.server, MULTIPLE_UID, 'update', {
        where: { id: created.id },
        data: { gallery: { set: [fileB, { id: fileB }] } },
      });

      expect(await countGalleryRows(created.id)).toBe(1);
    });
  });

  describe('single media outside a top-level field', () => {
    test('connect inside a component leaves one join row', async () => {
      const created = await createEntry(
        COMP_UID,
        { block: { media: fileA } },
        { populate: ['block.media'] }
      );
      expect(created.statusCode).toBe(201);
      const componentId = created.body.data.block.id;
      expect(await countJoinRows(componentId, 'media', COVER_COMPONENT_UID)).toBe(1);

      const update = await updateEntry(
        COMP_UID,
        created.body.data.documentId,
        { block: { id: componentId, media: { connect: [fileB] } } },
        { populate: ['block.media'] }
      );
      expect(update.statusCode).toBe(200);
      expect(update.body.data.block.media.id).toBe(fileB);
      expect(await countJoinRows(update.body.data.block.id, 'media', COVER_COMPONENT_UID)).toBe(1);
    });

    test('connect on a draft-and-publish entry leaves one join row', async () => {
      const created = await createEntry(DP_UID, { cover: fileA }, { populate: ['cover'] });
      expect(created.statusCode).toBe(201);
      const { id, documentId } = created.body.data;
      expect(await countJoinRows(id, 'cover', DP_UID)).toBe(1);

      const update = await updateEntry(
        DP_UID,
        documentId,
        { cover: { connect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(update.statusCode).toBe(200);
      expect(update.body.data.cover.id).toBe(fileB);
      expect(await countJoinRows(update.body.data.id, 'cover', DP_UID)).toBe(1);
    });
  });

  describe('pre-existing duplicate single-media rows', () => {
    // Databases that ran the old connect path can already hold a hidden extra row.
    // connect and set collapse those to one. disconnect is not covered here: removing
    // the visible file still leaves the hidden row, and whether this PR should clean
    // that up is a separate decision.
    const seedDuplicateCover = async () => {
      const entry = await createWithCover();
      const { tableName, joinColumn, idColumn, typeColumn } = await morphJoinInfo();
      const [current] = await getConnection(tableName).where({
        [idColumn]: entry.id,
        [typeColumn]: SINGLE_UID,
        field: 'cover',
      });

      const duplicate = { ...current };
      delete duplicate.id;
      duplicate[joinColumn] = fileC;
      duplicate.order = Number(current.order) + 1;
      await getConnection(tableName).insert(duplicate);

      expect(await countJoinRows(entry.id, 'cover')).toBe(2);
      expect((await readCover(entry.documentId)).id).toBe(fileA);
      return entry;
    };

    test('empty connect keeps both rows; connect and set collapse to one', async () => {
      const untouched = await seedDuplicateCover();
      const noop = await updateEntry(
        SINGLE_UID,
        untouched.documentId,
        { cover: { connect: [] } },
        { populate: ['cover'] }
      );
      expect(noop.statusCode).toBe(200);
      expect(noop.body.data.cover.id).toBe(fileA);
      expect(await countJoinRows(untouched.id, 'cover')).toBe(2);

      const connected = await seedDuplicateCover();
      const connect = await updateEntry(
        SINGLE_UID,
        connected.documentId,
        { cover: { connect: [fileB] } },
        { populate: ['cover'] }
      );
      expect(connect.statusCode).toBe(200);
      expect(connect.body.data.cover.id).toBe(fileB);
      expect(await countJoinRows(connected.id, 'cover')).toBe(1);

      const replaced = await seedDuplicateCover();
      const set = await updateEntry(
        SINGLE_UID,
        replaced.documentId,
        { cover: { set: [fileB] } },
        { populate: ['cover'] }
      );
      expect(set.statusCode).toBe(200);
      expect(set.body.data.cover.id).toBe(fileB);
      expect(await countJoinRows(replaced.id, 'cover')).toBe(1);
    });
  });
});
