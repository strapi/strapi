import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { Database, drizzleOrm, errors } from '@strapi/database';
import type { UID } from '@strapi/types';

import { transformContentTypesToModels } from '../../../../utils/transform-content-types-to-models';
import { load, sync } from '../inverse-morph-relations';

const { asc, eq } = drizzleOrm;

const NOTE_UID: UID.ContentType = 'api::note.note';
const TOPIC_UID: UID.ContentType = 'api::topic.topic';
const REMARK_UID: UID.ContentType = 'api::remark.remark';

const contentTypes: Record<string, any> = {
  [NOTE_UID]: {
    uid: NOTE_UID,
    modelType: 'contentType',
    modelName: 'note',
    collectionName: 'notes',
    options: { draftAndPublish: true },
    attributes: {
      locale: { type: 'string' },
      publishedAt: { type: 'datetime' },
      remarks: { type: 'relation', relation: 'morphMany', target: REMARK_UID, morphBy: 'subject' },
    },
  },
  [TOPIC_UID]: {
    uid: TOPIC_UID,
    modelType: 'contentType',
    modelName: 'topic',
    collectionName: 'topics',
    options: { draftAndPublish: false },
    attributes: {
      remarks: { type: 'relation', relation: 'morphMany', target: REMARK_UID, morphBy: 'subject' },
    },
  },
  [REMARK_UID]: {
    uid: REMARK_UID,
    modelType: 'contentType',
    modelName: 'remark',
    collectionName: 'remarks',
    options: { draftAndPublish: false },
    attributes: {
      subject: { type: 'relation', relation: 'morphToOne' },
    },
  },
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-inverse-morph-relations-'));
let dbCount = 0;
let db: Database;

const PUBLISHED_AT = '2024-01-01 00:00:00.000';

/**
 * Note doc1: published 1 (en) and 2 (fr). Topic 1 shares the id of note 1.
 * Remarks 100 and 102 belong to note 1, 101 to note 2, 103 to topic 1, 104 to nothing.
 */
const seed = async () => {
  await db.insertInBatches('notes', [
    { id: 1, document_id: 'doc1', locale: 'en', published_at: PUBLISHED_AT },
    { id: 2, document_id: 'doc1', locale: 'fr', published_at: PUBLISHED_AT },
  ]);
  await db.insertInBatches('topics', [{ id: 1, document_id: 'topic1' }]);
  await db.insertInBatches('remarks', [
    { id: 100, target_id: 1, target_type: NOTE_UID },
    { id: 101, target_id: 2, target_type: NOTE_UID },
    { id: 102, target_id: 1, target_type: NOTE_UID },
    { id: 103, target_id: 1, target_type: TOPIC_UID },
    { id: 104, target_id: null, target_type: null },
  ]);
};

/** What publish does before sync: delete the old versions (which clears their morph links) and create new ones */
const replaceVersions = async (newVersions: { id: number; locale: string | null }[]) => {
  const notes = db.table('notes') as any;
  const remarks = db.table('remarks') as any;
  await db.drizzle().delete(notes);
  await db
    .drizzle()
    .update(remarks)
    .set({ target_id: null, target_type: null })
    .where(eq(remarks.target_type, NOTE_UID));
  await db.insertInBatches(
    'notes',
    newVersions.map(({ id, locale }) => ({
      id,
      document_id: 'doc1',
      locale,
      published_at: PUBLISHED_AT,
    }))
  );
};

const remarkRows = async () => {
  const remarks = db.table('remarks') as any;
  return db
    .drizzle()
    .select({ id: remarks.id, ownerId: remarks.target_id, type: remarks.target_type })
    .from(remarks)
    .orderBy(asc(remarks.id));
};

describe('inverse-morph-relations', () => {
  beforeEach(async () => {
    dbCount += 1;
    db = new Database({
      connection: {
        client: 'sqlite',
        connection: { filename: path.join(tmpDir, `inverse-morph-${dbCount}.db`) },
        useNullAsDefault: true,
      },
      settings: { runMigrations: false, migrations: { dir: path.join(tmpDir, 'migrations') } },
    } as any);

    const models = transformContentTypesToModels(
      Object.values(contentTypes),
      db.metadata.identifiers
    );
    await db.init({ models });
    await db.schema.create();

    global.strapi = { db, contentTypes, components: {} } as any;

    await seed();
  });

  afterEach(async () => {
    await db.destroy();
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('load', () => {
    it('loads the rows that link to the entries through the morph columns', async () => {
      expect(await load(NOTE_UID, [1, 2])).toEqual([
        {
          attributeName: 'remarks',
          tableName: 'remarks',
          idColumnName: 'target_id',
          typeColumnName: 'target_type',
          rows: [
            { id: 100, ownerId: 1 },
            { id: 101, ownerId: 2 },
            { id: 102, ownerId: 1 },
          ],
        },
      ]);
    });

    it('loads nothing without ids or links', async () => {
      expect(await load(NOTE_UID, [])).toEqual([]);
      expect(await load(NOTE_UID, [3])).toEqual([]);
    });
  });

  describe('sync', () => {
    it('does nothing when the old versions own no link', async () => {
      const query = vi.spyOn(db, 'query');

      await sync(NOTE_UID, 'doc1', [{ id: 1, locale: 'en' }], []);

      expect(query).not.toHaveBeenCalled();
    });

    it('re-points each row to the new version of its owner locale', async () => {
      const links = await load(NOTE_UID, [1, 2]);
      await replaceVersions([
        { id: 11, locale: 'en' },
        { id: 12, locale: 'fr' },
      ]);

      await sync(
        NOTE_UID,
        'doc1',
        [
          { id: 1, locale: 'en' },
          { id: 2, locale: 'fr' },
        ],
        links
      );

      expect(await remarkRows()).toEqual([
        { id: 100, ownerId: 11, type: NOTE_UID },
        { id: 101, ownerId: 12, type: NOTE_UID },
        { id: 102, ownerId: 11, type: NOTE_UID },
        { id: 103, ownerId: 1, type: TOPIC_UID },
        { id: 104, ownerId: null, type: null },
      ]);
    });

    it('matches a non-localized version, whose locale is null', async () => {
      const links = await load(NOTE_UID, [1]);
      await replaceVersions([{ id: 11, locale: null }]);

      await sync(NOTE_UID, 'doc1', [{ id: 1, locale: null }], links);

      expect((await remarkRows()).filter((row) => row.ownerId === 11)).toEqual([
        { id: 100, ownerId: 11, type: NOTE_UID },
        { id: 102, ownerId: 11, type: NOTE_UID },
      ]);
    });

    // Another write can re-own a row between `load` and `sync`: only rows still ownerless move
    it('updates only the rows that no entry owns', async () => {
      const links = await load(NOTE_UID, [1]);
      await replaceVersions([{ id: 11, locale: 'en' }]);
      const remarks = db.table('remarks') as any;
      await db
        .drizzle()
        .update(remarks)
        .set({ target_id: 1, target_type: TOPIC_UID })
        .where(eq(remarks.id, 102));

      await sync(NOTE_UID, 'doc1', [{ id: 1, locale: 'en' }], links);

      const rows = await remarkRows();
      expect(rows.find((row) => row.id === 100)).toEqual({ id: 100, ownerId: 11, type: NOTE_UID });
      expect(rows.find((row) => row.id === 102)).toEqual({ id: 102, ownerId: 1, type: TOPIC_UID });
    });

    it('throws an InvalidRelationError when an owner has no new version', async () => {
      const links = await load(NOTE_UID, [1]);
      await replaceVersions([]);

      await expect(sync(NOTE_UID, 'doc1', [{ id: 1, locale: 'en' }], links)).rejects.toBeInstanceOf(
        errors.InvalidRelationError
      );
      expect((await remarkRows()).filter((row) => row.type === NOTE_UID)).toEqual([]);
    });
  });
});
