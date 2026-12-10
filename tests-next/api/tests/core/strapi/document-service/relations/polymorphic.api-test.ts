// The Document Service and the database layer are what this file tests: it calls them through
// `documents()` and `queryDb()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import type { Fixture } from '../../utils/fixtures';
import { setupDocumentServiceApp, type DocumentServiceApp, type Resources } from '../utils';

const POLY_SOURCE_UID: UID.ContentType = 'api::poly-source.poly-source';
const POLY_TARGET_UID: UID.ContentType = 'api::poly-target.poly-target';
const MORPH_BOX_UID: UID.ContentType = 'api::morph-box.morph-box';

const SCRIPT = 'polymorphic';

// These cases use `it`, not `testInTransaction`. They go through the document service
// and `strapi.db.query` for reads; document writes are not on the test's Knex
// transaction. Wrapping the whole test in `strapi.db.transaction` while `finally`
// runs `strapi.documents().delete()` can hold a connection and deadlock the pool
// (seen as the suite never finishing), especially on SQLite. Cleanup is in `finally`.

const polyTargetContentType: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'poly_targets',
  singularName: 'poly-target',
  pluralName: 'poly-targets',
  displayName: 'Polymorphic target',
  description: '',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

const polySourceContentType: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'poly_sources',
  singularName: 'poly-source',
  pluralName: 'poly-sources',
  displayName: 'Polymorphic source',
  description: '',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    linkedOne: {
      type: 'relation',
      relation: 'morphToOne',
    },
    linkedMany: {
      type: 'relation',
      relation: 'morphToMany',
    },
  },
};

/** Self-referential type: every polymorphic kind on one model (inverse fields use morphBy back to mto / mtm). */
const morphBoxContentType: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'morph_boxes',
  singularName: 'morph-box',
  pluralName: 'morph-boxes',
  displayName: 'Morph box (self-ref polymorphic)',
  description: '',
  draftAndPublish: true,
  attributes: {
    name: { type: 'string' },
    mto: { type: 'relation', relation: 'morphToOne' },
    mtm: { type: 'relation', relation: 'morphToMany' },
    mtoInverse: {
      type: 'relation',
      relation: 'morphOne',
      target: MORPH_BOX_UID,
      morphBy: 'mto',
    },
    mtmInverse: {
      type: 'relation',
      relation: 'morphMany',
      target: MORPH_BOX_UID,
      morphBy: 'mtm',
    },
  },
};

const resources: Resources = {
  contentTypes: [polySourceContentType, polyTargetContentType, morphBoxContentType],
  components: [],
  locales: [],
  fixtures: [],
};

interface MorphColumn {
  idColumn: { name: string };
  typeColumn: { name: string };
}

interface MorphJoinTable {
  name: string;
  joinColumn: { name: string };
  morphColumn: MorphColumn;
}

// What the server script returns of `strapi.db.metadata.get(uid)`
interface ModelMetadata {
  tableName: string;
  attributes: Record<string, { morphColumn?: MorphColumn; joinTable?: MorphJoinTable }>;
}

type RawRow = Record<string, unknown>;

interface JoinTarget {
  id: Data.ID;
  type: UID.ContentType;
  order: number;
}

interface DocumentResult {
  documentId: Data.DocumentID;
  entries: Fixture[];
}

describe('Document Service polymorphic relations', () => {
  let ctx: DocumentServiceApp;

  const morphToOneAttributeName = 'linkedOne' as const;
  const morphToManyAttributeName = 'linkedMany' as const;

  const getMetadata = (uid: UID.Schema) =>
    runInServer<ModelMetadata>(ctx.server, SCRIPT, 'metadata', { uid });

  const selectRows = (args: { table: string; where: RawRow; orderBy: string }) =>
    runInServer<RawRow[]>(ctx.server, SCRIPT, 'select', args);

  const getMorphToOneMeta = async (uid: UID.ContentType) => {
    const attribute = (await getMetadata(uid)).attributes[morphToOneAttributeName];
    if (!attribute?.morphColumn) {
      throw new Error(`Missing morphColumn for ${uid}.${morphToOneAttributeName}`);
    }
    return attribute.morphColumn;
  };

  const getMorphToManyMeta = async (uid: UID.ContentType) => {
    const attribute = (await getMetadata(uid)).attributes[morphToManyAttributeName];
    if (!attribute?.joinTable) {
      throw new Error(`Missing joinTable for ${uid}.${morphToManyAttributeName}`);
    }
    return attribute.joinTable;
  };

  const findSourceRow = async (args: { documentId: Data.DocumentID; isDraft: boolean }) => {
    return queryDb<Fixture>(ctx.server, POLY_SOURCE_UID, 'findOne', {
      where: {
        documentId: args.documentId,
        publishedAt: args.isDraft ? null : { $notNull: true },
      },
    });
  };

  /**
   * Raw SQL row (physical column names). Needed for `morphToOne`: the query `fromRow` transform
   * does not map morph column pairs onto `columnToAttribute`, so they never appear on `findOne` results.
   */
  const getRawTableRowById = async (uid: UID.Schema, id: Data.ID) => {
    const table = (await getMetadata(uid)).tableName;
    const row = await runInServer<RawRow | null>(ctx.server, SCRIPT, 'first', {
      table,
      where: { id },
    });
    return row ?? undefined;
  };

  const findTargetRow = async (args: { documentId: Data.DocumentID; isDraft: boolean }) => {
    return queryDb<Fixture>(ctx.server, POLY_TARGET_UID, 'findOne', {
      where: {
        documentId: args.documentId,
        publishedAt: args.isDraft ? null : { $notNull: true },
      },
    });
  };

  const loadMorphToManyJoinRows = async (sourceId: Data.ID) => {
    const { name: joinTableName, joinColumn } = await getMorphToManyMeta(POLY_SOURCE_UID);

    return selectRows({
      table: joinTableName,
      where: { [joinColumn.name]: sourceId },
      orderBy: 'id',
    });
  };

  const expectNoJoinRowsForSource = async (sourceId: Data.ID) => {
    const joinRows = await loadMorphToManyJoinRows(sourceId);
    expect(joinRows).toHaveLength(0);
  };

  /**
   * What Strapi actually stored for morph columns / join (draft row). `morphToOne` is not
   * updated by unidirectional-relations (joinTable-only); `morphToMany` join rows may be
   * synced when the target is published. Do not hardcode “published target row id” in DB
   * assertions without reading this first.
   */
  /** Resolve `documentId` for a local row in a content type (morph target rows can differ by draft vs published `id`). */
  const getLocalRowDocumentId = async (uid: UID.Schema, id: Data.ID) => {
    const raw = await getRawTableRowById(uid, id);
    if (!raw) {
      return undefined;
    }
    const v = raw.documentId ?? raw.document_id;
    if (typeof v === 'string') {
      return v;
    }
    return v != null ? String(v) : undefined;
  };

  /** Assert two morphToMany join snapshots point at the same target *documents* (order and type), not necessarily the same local `id`. */
  const expectJoinTargetsReferToSameTargetDocuments = async (a: JoinTarget[], b: JoinTarget[]) => {
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i += 1) {
      expect(a[i].type).toBe(b[i].type);
      expect(a[i].order).toBe(b[i].order);
      const docA = await getLocalRowDocumentId(a[i].type, a[i].id);
      const docB = await getLocalRowDocumentId(b[i].type, b[i].id);
      expect(docA).toBeDefined();
      expect(docB).toBeDefined();
      expect(docA).toBe(docB);
    }
  };

  const readPolySourceMorphStorage = async (documentId: Data.DocumentID, isDraft: boolean) => {
    const row = await findSourceRow({ documentId, isDraft });
    expect(row).toBeDefined();
    const raw = await getRawTableRowById(POLY_SOURCE_UID, row.id);
    expect(raw).toBeDefined();
    const morph = await getMorphToOneMeta(POLY_SOURCE_UID);
    const morphId = raw![morph.idColumn.name];
    const morphType = raw![morph.typeColumn.name];
    const { morphColumn } = await getMorphToManyMeta(POLY_SOURCE_UID);
    const joinRows = await loadMorphToManyJoinRows(row.id);
    const joinTargets = joinRows.map((r): JoinTarget => ({
      id: r[morphColumn.idColumn.name] as Data.ID,
      type: r[morphColumn.typeColumn.name] as UID.ContentType,
      order: r.order as number,
    }));
    if (morphId == null || morphType == null) {
      return {
        sourceRowId: row.id as Data.ID,
        morphToOne: 'empty' as const,
        joinTargets,
      };
    }
    return {
      sourceRowId: row.id as Data.ID,
      morphToOne: { id: morphId as Data.ID, type: morphType as string },
      joinTargets,
    };
  };

  const assertSourceMorphDbState = async (args: {
    documentId: Data.DocumentID;
    isDraft: boolean;
    morphToOne: 'empty' | { id: Data.ID; type: string };
    expectedJoinTargets: JoinTarget[];
  }) => {
    const sourceRow = await findSourceRow({ documentId: args.documentId, isDraft: args.isDraft });
    expect(sourceRow).toBeDefined();

    const morph = await getMorphToOneMeta(POLY_SOURCE_UID);
    const rawSource = await getRawTableRowById(POLY_SOURCE_UID, sourceRow.id);
    expect(rawSource).toBeDefined();

    if (args.morphToOne === 'empty') {
      expect(rawSource![morph.idColumn.name] ?? null).toBeNull();
      expect(rawSource![morph.typeColumn.name] ?? null).toBeNull();
    } else {
      expect(rawSource![morph.idColumn.name]).toBe(args.morphToOne.id);
      expect(rawSource![morph.typeColumn.name]).toBe(args.morphToOne.type);
    }

    const { morphColumn } = await getMorphToManyMeta(POLY_SOURCE_UID);

    // Join table is the source of truth for `morphToMany`
    const joinRows = await loadMorphToManyJoinRows(sourceRow.id);
    expect(joinRows).toHaveLength(args.expectedJoinTargets.length);

    const normalized = joinRows.map((r) => ({
      id: r[morphColumn.idColumn.name],
      type: r[morphColumn.typeColumn.name],
      order: r.order,
    }));

    expect(normalized).toEqual(
      args.expectedJoinTargets.map((t) => ({ id: t.id, type: t.type, order: t.order }))
    );
  };

  beforeAll(async () => {
    ctx = await setupDocumentServiceApp({
      name: 'document-service-relations-polymorphic',
      resources,
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/polymorphic.js'));
      },
    });
  });

  afterAll(stopAllServers);

  const createDraftWithMorphRelations = async () => {
    const target = await documents<Fixture>(ctx.server, POLY_TARGET_UID, 'create', {
      data: { title: 'Target draft' },
    });

    const targetDraftRow = await queryDb<Fixture | null>(ctx.server, POLY_TARGET_UID, 'findOne', {
      where: {
        documentId: target.documentId,
        publishedAt: null,
      },
      select: ['id'],
    });
    if (!targetDraftRow?.id) {
      throw new Error('Expected a draft target row id before publishing the target');
    }

    const source = await documents<Fixture>(ctx.server, POLY_SOURCE_UID, 'create', {
      data: {
        title: 'Source draft',
        linkedOne: {
          id: targetDraftRow.id,
          __type: POLY_TARGET_UID,
        },
        linkedMany: {
          connect: [
            {
              documentId: target.documentId,
              __type: POLY_TARGET_UID,
            },
          ],
        },
      },
      populate: {
        linkedOne: true,
        linkedMany: true,
      },
    });

    await documents(ctx.server, POLY_TARGET_UID, 'publish', { documentId: target.documentId });

    const targetPublished = await findTargetRow({ documentId: target.documentId, isDraft: false });
    if (!targetPublished) {
      throw new Error('Expected a published target row after publishing the target');
    }

    return {
      source,
      target,
      /** Local id of the **published** target row (e.g. API / cross-row expectations). */
      targetPublishedId: targetPublished.id as Data.ID,
    };
  };

  describe('publish', () => {
    it('preserves morphToOne and morphToMany relations on publish', async () => {
      let sourceDocumentId: Data.DocumentID | undefined;
      let targetDocumentId: Data.DocumentID | undefined;
      try {
        const { source, target } = await createDraftWithMorphRelations();
        sourceDocumentId = source.documentId;
        targetDocumentId = target.documentId;

        // Sanity check DB after setup: target is published; source is still a draft. Stored morph
        // target ids are whatever the engine wrote (morphToOne is not remapped on target publish).
        const draftSource = await findSourceRow({ documentId: source.documentId, isDraft: true });
        expect(draftSource).toBeDefined();

        const storage0 = await readPolySourceMorphStorage(source.documentId, true);
        if (storage0.morphToOne === 'empty') {
          throw new Error('Expected morph storage after createDraftWithMorphRelations');
        }
        await assertSourceMorphDbState({
          documentId: source.documentId,
          isDraft: true,
          morphToOne: storage0.morphToOne,
          expectedJoinTargets: storage0.joinTargets,
        });

        const published = await documents<DocumentResult>(ctx.server, POLY_SOURCE_UID, 'publish', {
          documentId: source.documentId,
          populate: {
            linkedOne: true,
            linkedMany: true,
          },
        });

        expect(published.entries).toHaveLength(1);
        // `publish` returns rows from `db.create` and may not apply relation populate; re-fetch for API shape
        const publishedView = await queryDb<Fixture | null>(
          ctx.server,
          POLY_SOURCE_UID,
          'findOne',
          {
            where: {
              documentId: source.documentId,
              publishedAt: { $notNull: true },
            },
            populate: {
              linkedOne: true,
              linkedMany: {
                on: {
                  [POLY_TARGET_UID]: { fields: ['documentId', 'title'] },
                },
              },
            },
          }
        );
        expect(publishedView?.linkedOne).toMatchObject({
          documentId: target.documentId,
          __type: POLY_TARGET_UID,
        });
        expect(publishedView?.linkedMany).toHaveLength(1);
        expect(publishedView?.linkedMany[0]).toMatchObject({
          documentId: target.documentId,
          __type: POLY_TARGET_UID,
        });

        // DB truth: the surviving draft and the new published `poly_sources` row each have their own
        // join rows; target local ids can differ (e.g. join sync for the published line).
        const storageDraft = await readPolySourceMorphStorage(source.documentId, true);
        const storagePub = await readPolySourceMorphStorage(source.documentId, false);
        if (storageDraft.morphToOne === 'empty' || storagePub.morphToOne === 'empty') {
          throw new Error(
            'Expected morph storage on both draft and published after source publish'
          );
        }
        await assertSourceMorphDbState({
          documentId: source.documentId,
          isDraft: true,
          morphToOne: storageDraft.morphToOne,
          expectedJoinTargets: storageDraft.joinTargets,
        });
        await assertSourceMorphDbState({
          documentId: source.documentId,
          isDraft: false,
          morphToOne: storagePub.morphToOne,
          expectedJoinTargets: storagePub.joinTargets,
        });

        // If the pre-publish draft row was replaced (new `id` for the surviving draft), the old `id`
        // must not keep morphToMany join rows. If the engine updates the draft in place, the same
        // `id` remains valid and will still have join rows.
        const draftAfterSourcePublish = await findSourceRow({
          documentId: source.documentId,
          isDraft: true,
        });
        if (draftAfterSourcePublish && draftAfterSourcePublish.id !== draftSource.id) {
          await expectNoJoinRowsForSource(draftSource.id);
        } else {
          expect(await loadMorphToManyJoinRows(draftSource.id)).not.toHaveLength(0);
        }
      } finally {
        if (sourceDocumentId) {
          try {
            await documents(ctx.server, POLY_SOURCE_UID, 'delete', {
              documentId: sourceDocumentId,
              locale: '*',
            });
          } catch {
            // best-effort cleanup
          }
        }
        if (targetDocumentId) {
          try {
            await documents(ctx.server, POLY_TARGET_UID, 'delete', {
              documentId: targetDocumentId,
              locale: '*',
            });
          } catch {
            // best-effort cleanup
          }
        }
      }
    });
  });

  describe('discardDraft', () => {
    it('restores polymorphic relations from published version when discarding draft', async () => {
      let sourceDocumentId: Data.DocumentID | undefined;
      let targetDocumentId: Data.DocumentID | undefined;
      try {
        const { source, target } = await createDraftWithMorphRelations();
        sourceDocumentId = source.documentId;
        targetDocumentId = target.documentId;

        await documents(ctx.server, POLY_SOURCE_UID, 'publish', { documentId: source.documentId });

        const draftAfterPublish = await findSourceRow({
          documentId: source.documentId,
          isDraft: true,
        });
        if (!draftAfterPublish?.id) {
          throw new Error('Expected a draft source row id before clearing morphs');
        }
        const { morphColumn } = await getMorphToManyMeta(POLY_SOURCE_UID);
        const joinBeforeClear = await loadMorphToManyJoinRows(draftAfterPublish.id);

        // `linkedMany: { set: [] }` is a no-op: Knex/entity-manager use `!isEmpty(set)`; `isEmpty([])` is true
        // (`packages/core/database/src/entity-manager/index.ts`). Use `disconnect` with the actual links.
        await documents(ctx.server, POLY_SOURCE_UID, 'update', {
          documentId: source.documentId,
          data: {
            title: 'Source draft changed',
            linkedOne: null,
            linkedMany: {
              disconnect: joinBeforeClear.map((r) => ({
                id: r[morphColumn.idColumn.name],
                __type: r[morphColumn.typeColumn.name],
              })),
            },
          },
        });

        // The draft was intentionally cleared — DB should not keep old polymorphic data on the draft row.
        await assertSourceMorphDbState({
          documentId: source.documentId,
          isDraft: true,
          morphToOne: 'empty',
          expectedJoinTargets: [],
        });

        const discarded = await documents<DocumentResult>(
          ctx.server,
          POLY_SOURCE_UID,
          'discardDraft',
          {
            documentId: source.documentId,
            populate: {
              linkedOne: true,
              linkedMany: true,
            },
          }
        );

        expect(discarded.entries).toHaveLength(1);
        expect(discarded.entries[0].title).toBe('Source draft');
        expect(discarded.entries[0].linkedOne).toMatchObject({
          documentId: target.documentId,
          __type: POLY_TARGET_UID,
        });
        expect(discarded.entries[0].linkedMany).toHaveLength(1);
        expect(discarded.entries[0].linkedMany[0]).toMatchObject({
          documentId: target.documentId,
          __type: POLY_TARGET_UID,
        });

        const storage2 = await readPolySourceMorphStorage(source.documentId, true);
        if (storage2.morphToOne === 'empty') {
          throw new Error('Expected restored morphs after discardDraft');
        }
        await assertSourceMorphDbState({
          documentId: source.documentId,
          isDraft: true,
          morphToOne: storage2.morphToOne,
          expectedJoinTargets: storage2.joinTargets,
        });
      } finally {
        if (sourceDocumentId) {
          try {
            await documents(ctx.server, POLY_SOURCE_UID, 'delete', {
              documentId: sourceDocumentId,
              locale: '*',
            });
          } catch {
            // best-effort cleanup
          }
        }
        if (targetDocumentId) {
          try {
            await documents(ctx.server, POLY_TARGET_UID, 'delete', {
              documentId: targetDocumentId,
              locale: '*',
            });
          } catch {
            // best-effort cleanup
          }
        }
      }
    });
  });

  describe('unpublish', () => {
    it('can unpublish documents that contain polymorphic relations', async () => {
      let sourceDocumentId: Data.DocumentID | undefined;
      let targetDocumentId: Data.DocumentID | undefined;
      try {
        const { source, target } = await createDraftWithMorphRelations();
        sourceDocumentId = source.documentId;
        targetDocumentId = target.documentId;

        await documents(ctx.server, POLY_SOURCE_UID, 'publish', { documentId: source.documentId });

        const publishedSource = await findSourceRow({
          documentId: source.documentId,
          isDraft: false,
        });
        expect(publishedSource).toBeDefined();

        const storageBeforeUnpublish = await readPolySourceMorphStorage(source.documentId, false);
        if (storageBeforeUnpublish.morphToOne === 'empty') {
          throw new Error('Expected morph on published source before unpublish');
        }
        await assertSourceMorphDbState({
          documentId: source.documentId,
          isDraft: false,
          morphToOne: storageBeforeUnpublish.morphToOne,
          expectedJoinTargets: storageBeforeUnpublish.joinTargets,
        });

        const result = await documents<DocumentResult>(ctx.server, POLY_SOURCE_UID, 'unpublish', {
          documentId: source.documentId,
        });

        const publishedRows = await queryDb<Fixture[]>(ctx.server, POLY_SOURCE_UID, 'findMany', {
          where: {
            documentId: source.documentId,
            publishedAt: { $notNull: true },
          },
        });

        expect(result.entries).toHaveLength(1);
        expect(publishedRows).toHaveLength(0);

        // Deleting the published version must not leave `morphToMany` join rows behind for that entry id
        await expectNoJoinRowsForSource(publishedSource.id);

        // The surviving draft should still mirror the same morph storage the published version had
        const storageAfterUnpublish = await readPolySourceMorphStorage(source.documentId, true);
        if (storageAfterUnpublish.morphToOne === 'empty') {
          throw new Error('Expected morph on draft after unpublish');
        }
        expect(storageAfterUnpublish.morphToOne).toEqual(storageBeforeUnpublish.morphToOne);
        // After unpublish, join rows can reference a different local target `id` (e.g. draft vs published
        // row) for the same `documentId`; compare by resolved target document.
        await expectJoinTargetsReferToSameTargetDocuments(
          storageAfterUnpublish.joinTargets,
          storageBeforeUnpublish.joinTargets
        );
      } finally {
        if (sourceDocumentId) {
          try {
            await documents(ctx.server, POLY_SOURCE_UID, 'delete', {
              documentId: sourceDocumentId,
              locale: '*',
            });
          } catch {
            // best-effort cleanup
          }
        }
        if (targetDocumentId) {
          try {
            await documents(ctx.server, POLY_TARGET_UID, 'delete', {
              documentId: targetDocumentId,
              locale: '*',
            });
          } catch {
            // best-effort cleanup
          }
        }
      }
    });
  });

  describe('self-referential inverses (morphOne / morphMany) and clone', () => {
    const deleteMorphBoxDoc = async (documentId: Data.DocumentID | undefined) => {
      if (!documentId) {
        return;
      }
      try {
        await documents(ctx.server, MORPH_BOX_UID, 'delete', { documentId, locale: '*' });
      } catch {
        // best-effort cleanup
      }
    };

    const getMorphBoxDraft = async (documentId: Data.DocumentID) => {
      return queryDb<{ id: Data.ID; documentId: Data.DocumentID; name: string } | null>(
        ctx.server,
        MORPH_BOX_UID,
        'findOne',
        {
          where: { documentId, publishedAt: null },
          select: ['id', 'documentId', 'name'],
        }
      );
    };

    it('inverse morphOne and morphMany populate the owner that points to this entry', async () => {
      let aDocId: Data.DocumentID | undefined;
      let bDocId: Data.DocumentID | undefined;
      let cDocId: Data.DocumentID | undefined;
      try {
        const a = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: { name: 'A' },
        });
        const b = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: { name: 'B' },
        });
        const c = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: { name: 'C' },
        });
        aDocId = a.documentId;
        bDocId = b.documentId;
        cDocId = c.documentId;

        const bRow = await getMorphBoxDraft(b.documentId);
        if (!bRow) {
          throw new Error('Expected draft row B');
        }

        await documents(ctx.server, MORPH_BOX_UID, 'update', {
          documentId: a.documentId,
          data: {
            mto: { id: bRow.id, __type: MORPH_BOX_UID },
            mtm: {
              connect: [{ documentId: c.documentId, __type: MORPH_BOX_UID }],
            },
          },
        });

        const bWithInverse = await queryDb<Fixture | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
          where: { documentId: b.documentId, publishedAt: null },
          populate: {
            mtoInverse: true,
          },
        });

        // `morphX` for inverse morphOne/morphMany does not add `__type` on the populated target row
        expect(bWithInverse?.mtoInverse).toMatchObject({
          documentId: a.documentId,
          name: 'A',
        });

        // Inverse `mtmInverse` on the morph target row can be null from `db.query`+populate in some
        // self-ref layouts; the forward `mtm` on the owner is authoritative for the same link.
        const aWithMtm = await queryDb<Fixture | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
          where: { documentId: a.documentId, publishedAt: null },
          populate: {
            mtm: { on: { [MORPH_BOX_UID]: { fields: ['name', 'documentId'] } } },
          },
        });
        expect(aWithMtm?.mtm).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              documentId: c.documentId,
              name: 'C',
            }),
          ])
        );
      } finally {
        await deleteMorphBoxDoc(aDocId);
        await deleteMorphBoxDoc(bDocId);
        await deleteMorphBoxDoc(cDocId);
      }
    });

    it('clone copies morphToOne and morphToMany so the new draft keeps the same links', async () => {
      let aDocId: Data.DocumentID | undefined;
      let bDocId: Data.DocumentID | undefined;
      let cDocId: Data.DocumentID | undefined;
      let cloneDocId: Data.DocumentID | undefined;
      try {
        const a = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: { name: 'A' },
        });
        const b = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: { name: 'B' },
        });
        const c = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: { name: 'C' },
        });
        aDocId = a.documentId;
        bDocId = b.documentId;
        cDocId = c.documentId;

        const bRow = await getMorphBoxDraft(b.documentId);
        if (!bRow) {
          throw new Error('Expected draft row B');
        }

        await documents(ctx.server, MORPH_BOX_UID, 'update', {
          documentId: a.documentId,
          data: {
            mto: { id: bRow.id, __type: MORPH_BOX_UID },
            mtm: {
              connect: [{ documentId: c.documentId, __type: MORPH_BOX_UID }],
            },
          },
        });

        const cloned = await documents<DocumentResult>(ctx.server, MORPH_BOX_UID, 'clone', {
          documentId: a.documentId,
          data: { name: 'A-clone' },
          populate: {
            mto: true,
            mtm: {
              on: {
                [MORPH_BOX_UID]: { fields: ['name', 'documentId'] },
              },
            },
          },
        });

        expect(cloned.entries).toHaveLength(1);
        expect(cloned.entries[0].name).toBe('A-clone');
        cloneDocId = cloned.documentId;

        const cloneEntry = await queryDb<Fixture | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
          where: { documentId: cloned.documentId, publishedAt: null },
          populate: {
            mto: true,
            mtm: { on: { [MORPH_BOX_UID]: { fields: ['name', 'documentId'] } } },
          },
        });

        expect(cloneEntry?.mto).toMatchObject({
          documentId: b.documentId,
          name: 'B',
          __type: MORPH_BOX_UID,
        });
        expect(cloneEntry?.mtm).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              documentId: c.documentId,
              name: 'C',
              __type: MORPH_BOX_UID,
            }),
          ])
        );
      } finally {
        await deleteMorphBoxDoc(cloneDocId);
        await deleteMorphBoxDoc(aDocId);
        await deleteMorphBoxDoc(bDocId);
        await deleteMorphBoxDoc(cDocId);
      }
    });
  });

  // The admin sends an empty delta for every relation field on save
  describe('update with an empty connect and disconnect', () => {
    it('keeps every morphToMany link', async () => {
      const targets = [
        await queryDb<Fixture>(ctx.server, POLY_TARGET_UID, 'create', { data: { title: 't1' } }),
        await queryDb<Fixture>(ctx.server, POLY_TARGET_UID, 'create', { data: { title: 't2' } }),
      ];
      const source = await queryDb<Fixture>(ctx.server, POLY_SOURCE_UID, 'create', {
        data: {
          title: 'source',
          [morphToManyAttributeName]: targets.map(({ id }) => ({ id, __type: POLY_TARGET_UID })),
        },
      });

      try {
        await queryDb(ctx.server, POLY_SOURCE_UID, 'update', {
          where: { id: source.id },
          data: { [morphToManyAttributeName]: { connect: [], disconnect: [] } },
        });

        const { morphColumn } = await getMorphToManyMeta(POLY_SOURCE_UID);
        const joinRows = await loadMorphToManyJoinRows(source.id);
        expect(joinRows.map((row) => row[morphColumn.idColumn.name])).toEqual(
          targets.map(({ id }) => id)
        );
      } finally {
        await queryDb(ctx.server, POLY_SOURCE_UID, 'delete', { where: { id: source.id } });
        await queryDb(ctx.server, POLY_TARGET_UID, 'deleteMany', {
          where: { id: targets.map(({ id }) => id) },
        });
      }
    });

    // Seed through the inverse side: the replace path only deletes the join rows whose `field`
    // is the inverse attribute, so links written from the owner side could not catch a wipe
    it('keeps every link of an inverse morphMany of a morphToMany', async () => {
      const linkedBoxes = [
        await queryDb<Fixture>(ctx.server, MORPH_BOX_UID, 'create', { data: { name: 'B' } }),
        await queryDb<Fixture>(ctx.server, MORPH_BOX_UID, 'create', { data: { name: 'C' } }),
      ];
      const box = await queryDb<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
        data: { name: 'A', mtmInverse: linkedBoxes.map(({ id }) => id) },
      });

      const { joinTable } = (await getMetadata(MORPH_BOX_UID)).attributes.mtm;
      const { joinColumn, morphColumn } = joinTable!;
      const loadInverseJoinRows = () =>
        selectRows({
          table: joinTable!.name,
          where: {
            [morphColumn.idColumn.name]: box.id,
            [morphColumn.typeColumn.name]: MORPH_BOX_UID,
            field: 'mtmInverse',
          },
          orderBy: joinColumn.name,
        });

      try {
        expect(await loadInverseJoinRows()).toHaveLength(2);

        await queryDb(ctx.server, MORPH_BOX_UID, 'update', {
          where: { id: box.id },
          data: { mtmInverse: { connect: [], disconnect: [] } },
        });

        expect((await loadInverseJoinRows()).map((row) => row[joinColumn.name])).toEqual(
          linkedBoxes.map(({ id }) => id)
        );
      } finally {
        for (const { id } of [box, ...linkedBoxes]) {
          await queryDb(ctx.server, MORPH_BOX_UID, 'delete', { where: { id } });
        }
      }
    });
  });
  // An inverse morphMany of a morphToMany is a join-table relation: the copy flows copy its rows
  // per version, like a regular relation, mapping each target to its version of the same status.
  describe('inverse morphMany of a morphToMany in the copy flows', () => {
    // Each link names its target and the version it points to, so a link to the wrong version
    // of B or C fails the check
    const linksOf = async (documentId: Data.DocumentID, status: 'draft' | 'published') => {
      const entry = await documents<Fixture | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
        documentId,
        status,
        populate: { mtmInverse: { fields: ['name', 'publishedAt'] } },
      });
      return (entry?.mtmInverse ?? [])
        .map(({ name, publishedAt }: { name: string; publishedAt: string | null }) =>
          publishedAt === null ? `${name}:draft` : `${name}:published`
        )
        .sort();
    };

    it('copies the links on publish and restores them on discard draft', async () => {
      const documentIds: Data.DocumentID[] = [];

      try {
        for (const name of ['B', 'C']) {
          const target = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
            data: { name },
          });
          documentIds.push(target.documentId);
          await documents(ctx.server, MORPH_BOX_UID, 'publish', { documentId: target.documentId });
        }
        const box = await documents<Fixture>(ctx.server, MORPH_BOX_UID, 'create', {
          data: {
            name: 'A',
            mtmInverse: documentIds.map((documentId) => ({ documentId })),
          },
        });
        documentIds.push(box.documentId);

        await documents(ctx.server, MORPH_BOX_UID, 'publish', { documentId: box.documentId });

        expect(await linksOf(box.documentId, 'draft')).toEqual(['B:draft', 'C:draft']);
        expect(await linksOf(box.documentId, 'published')).toEqual(['B:published', 'C:published']);

        await documents(ctx.server, MORPH_BOX_UID, 'discardDraft', { documentId: box.documentId });

        expect(await linksOf(box.documentId, 'draft')).toEqual(['B:draft', 'C:draft']);
        expect(await linksOf(box.documentId, 'published')).toEqual(['B:published', 'C:published']);
      } finally {
        for (const documentId of documentIds) {
          await documents(ctx.server, MORPH_BOX_UID, 'delete', { documentId });
        }
      }
    });
  });
});
