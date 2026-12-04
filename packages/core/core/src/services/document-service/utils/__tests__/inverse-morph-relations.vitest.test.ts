import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { errors } from '@strapi/database';

import { sync } from '../inverse-morph-relations';
import type { InverseMorphLinks } from '../inverse-morph-relations';
import { createSqliteDatabase, type SqliteDatabase } from './sqlite-database.test.utils';

const NOTE_UID = 'api::note.note' as any;
const DOCUMENT_ID = 'doc1';

const createLinks = (rows: InverseMorphLinks['rows']): InverseMorphLinks[] => [
  {
    attributeName: 'remarks',
    tableName: 'remarks',
    idColumnName: 'subject_id',
    typeColumnName: 'subject_type',
    rows,
  },
];

const OTHER_UID = 'api::other.other';

describe('inverse-morph-relations', () => {
  let sqlite: SqliteDatabase;
  let findMany: ReturnType<typeof vi.fn>;

  /**
   * The `remarks` rows: 100 to 102 were cleared by the deletion of their owner, 103 was re-owned
   * since, 104 belongs to another entry
   */
  const mockStrapi = async (newVersions: { id: number; locale: string | null }[]) => {
    findMany = vi.fn().mockResolvedValue(newVersions);

    await sqlite.insertRows('remarks', [
      { id: 100, subject_id: null, subject_type: null },
      { id: 101, subject_id: null, subject_type: null },
      { id: 102, subject_id: null, subject_type: null },
      { id: 103, subject_id: 50, subject_type: OTHER_UID },
      { id: 104, subject_id: 7, subject_type: NOTE_UID },
    ]);

    (global as any).strapi = {
      db: sqlite.withOverrides({ query: vi.fn().mockReturnValue({ findMany }) }),
    };
  };

  const getRemarks = async () =>
    Object.fromEntries(
      (await sqlite.selectRows('remarks')).map((row) => [
        row.id,
        { subject_id: row.subject_id, subject_type: row.subject_type },
      ])
    );

  const untouched = {
    100: { subject_id: null, subject_type: null },
    101: { subject_id: null, subject_type: null },
    102: { subject_id: null, subject_type: null },
    103: { subject_id: 50, subject_type: OTHER_UID },
    104: { subject_id: 7, subject_type: NOTE_UID },
  };

  beforeEach(async () => {
    sqlite = await createSqliteDatabase({
      remarks: 'subject_id integer, subject_type varchar(255)',
    });
  });

  afterEach(async () => {
    await sqlite.destroy();
  });

  describe('sync', () => {
    it('does nothing when the old versions own no link', async () => {
      await mockStrapi([]);

      await sync(NOTE_UID, DOCUMENT_ID, [{ id: 1, locale: 'en' }], []);

      expect(findMany).not.toHaveBeenCalled();
      expect(await getRemarks()).toEqual(untouched);
    });

    // The new versions come from the database, not from the publish response, whose fields
    // depend on the caller's `fields` param
    it('reads the new published versions of the document from the database', async () => {
      await mockStrapi([{ id: 11, locale: 'en' }]);

      await sync(
        NOTE_UID,
        DOCUMENT_ID,
        [{ id: 1, locale: 'en' }],
        createLinks([{ id: 100, ownerId: 1 }])
      );

      expect(findMany).toHaveBeenCalledWith({
        where: { documentId: DOCUMENT_ID, publishedAt: { $ne: null } },
        select: ['id', 'locale'],
      });
    });

    it('re-points each row to the new version of its owner locale', async () => {
      await mockStrapi([
        { id: 11, locale: 'en' },
        { id: 12, locale: 'fr' },
      ]);

      await sync(
        NOTE_UID,
        DOCUMENT_ID,
        [
          { id: 1, locale: 'en' },
          { id: 2, locale: 'fr' },
        ],
        createLinks([
          { id: 100, ownerId: 1 },
          { id: 101, ownerId: 2 },
          { id: 102, ownerId: 1 },
        ])
      );

      expect(await getRemarks()).toEqual({
        ...untouched,
        100: { subject_id: 11, subject_type: NOTE_UID },
        101: { subject_id: 12, subject_type: NOTE_UID },
        102: { subject_id: 11, subject_type: NOTE_UID },
      });
    });

    it('matches a non-localized version, whose locale is null', async () => {
      await mockStrapi([{ id: 11, locale: null }]);

      await sync(
        NOTE_UID,
        DOCUMENT_ID,
        [{ id: 1, locale: null }],
        createLinks([{ id: 100, ownerId: 1 }])
      );

      expect(await getRemarks()).toEqual({
        ...untouched,
        100: { subject_id: 11, subject_type: NOTE_UID },
      });
    });

    // Another write can re-own a row between `load` and `sync`: only rows still ownerless move
    it('updates only the rows that no entry owns', async () => {
      await mockStrapi([{ id: 11, locale: 'en' }]);

      await sync(
        NOTE_UID,
        DOCUMENT_ID,
        [{ id: 1, locale: 'en' }],
        createLinks([
          { id: 100, ownerId: 1 },
          { id: 103, ownerId: 1 },
        ])
      );

      expect(await getRemarks()).toEqual({
        ...untouched,
        100: { subject_id: 11, subject_type: NOTE_UID },
      });
    });

    it('throws an InvalidRelationError when an owner has no new version', async () => {
      await mockStrapi([]);

      await expect(
        sync(
          NOTE_UID,
          DOCUMENT_ID,
          [{ id: 1, locale: 'en' }],
          createLinks([{ id: 100, ownerId: 1 }])
        )
      ).rejects.toBeInstanceOf(errors.InvalidRelationError);
      expect(await getRemarks()).toEqual(untouched);
    });
  });
});
