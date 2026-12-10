/**
 * Duplicate-form relation operations nested in components and dynamic zones must override the
 * source entry's populated relation data when cloning.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';

const SCRIPT = 'clone-nested-relation-operations';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const RELATION_CONTAINER_UID: UID.Component = 'default.relation-container';
const PLAIN_BLOCK_UID: UID.Component = 'default.plain-block';

type Entry = {
  id: Data.ID;
  documentId: Data.DocumentID;
};

type CloneResult<T> = {
  documentId: Data.DocumentID;
  entries: Array<T & Entry>;
};

type RelationContainer = {
  id?: Data.ID;
  label?: string;
  tag?: {
    documentId?: Data.DocumentID;
  } | null;
  legacyTag?: {
    documentId?: Data.DocumentID;
  } | null;
  mto?: {
    documentId?: Data.DocumentID;
  } | null;
};

type ProductWithNestedRelations = {
  details?: RelationContainer | null;
  relatedItems?: RelationContainer[];
  sections?: Array<RelationContainer & { __component?: string }>;
};

/** What the old test read in `strapi.db.metadata.get(uid)`. */
type Metadata = {
  tableName: string;
  attributes: Record<
    string,
    | {
        joinColumn?: { name: string };
        morphColumn?: { idColumn: { name: string }; typeColumn: { name: string } };
      }
    | undefined
  >;
};

/** A relation copy the clone defers until the cloned entry exists. */
type DeferredRelationCopy = {
  schemaUid: UID.Schema;
  attributeName: string;
  kind: 'joinTable' | 'fkColumn' | 'morphToOne';
  ownerPath: string | null;
};

const relationContainerModel: ComponentDefinition = {
  uid: RELATION_CONTAINER_UID,
  attributes: {
    label: { type: 'string' },
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
    },
    legacyTag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
      useJoinTable: false,
    },
    mto: { type: 'relation', relation: 'morphToOne' },
  },
  displayName: 'relation-container',
};

const plainBlockModel: ComponentDefinition = {
  uid: PLAIN_BLOCK_UID,
  attributes: {
    label: { type: 'string' },
    mto: { type: 'relation', relation: 'morphToOne' },
  },
  displayName: 'plain-block',
};

const productModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    details: {
      type: 'component',
      component: RELATION_CONTAINER_UID,
    },
    relatedItems: {
      type: 'component',
      repeatable: true,
      component: RELATION_CONTAINER_UID,
    },
    sections: {
      type: 'dynamiczone',
      components: [RELATION_CONTAINER_UID, PLAIN_BLOCK_UID],
    },
  },
  draftAndPublish: true,
  displayName: 'Product',
  singularName: 'product',
  pluralName: 'products',
};

const tagModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
  },
  draftAndPublish: true,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

const populate = {
  details: {
    populate: { tag: true, legacyTag: true, mto: true },
  },
  relatedItems: {
    populate: { tag: true, legacyTag: true, mto: true },
  },
  sections: {
    on: {
      [RELATION_CONTAINER_UID]: {
        populate: { tag: true, legacyTag: true, mto: true },
      },
      [PLAIN_BLOCK_UID]: {
        populate: { mto: true },
      },
    },
  },
} as const;

const getMetadata = (uid: UID.Schema) =>
  runInServer<Metadata>(ctx.server, SCRIPT, 'metadata', { uid });

const getRow = (table: string, id: Data.ID | undefined, columns: string[]) =>
  runInServer<Record<string, unknown> | null>(ctx.server, SCRIPT, 'row', { table, id, columns });

const applyDeferredCloneRelationCopies = (
  rootUid: UID.ContentType,
  sourceRootId: Data.ID,
  targetRootId: Data.ID,
  originalData: Record<string, unknown>,
  clonedData: Record<string, unknown>,
  deferredCopies: DeferredRelationCopy[]
) =>
  runInServer(ctx.server, SCRIPT, 'applyDeferredCloneRelationCopies', [
    rootUid,
    sourceRootId,
    targetRootId,
    originalData,
    clonedData,
    deferredCopies,
  ]);

const createTag = (name: string) =>
  documents<Entry>(ctx.server, TAG_UID, 'create', { data: { name } });

const createProduct = (params: Record<string, unknown>) =>
  documents<Entry & ProductWithNestedRelations>(ctx.server, PRODUCT_UID, 'create', params);

const cloneProduct = (params: Record<string, unknown>) =>
  documents<CloneResult<ProductWithNestedRelations>>(ctx.server, PRODUCT_UID, 'clone', params);

const findProduct = (documentId: Data.DocumentID) =>
  documents<ProductWithNestedRelations | null>(ctx.server, PRODUCT_UID, 'findOne', {
    documentId,
    status: 'draft',
    populate,
  });

const nestedTagDocumentId = (container: RelationContainer | null | undefined) =>
  container?.tag?.documentId ?? null;

const nestedLegacyTagDocumentId = (container: RelationContainer | null | undefined) =>
  container?.legacyTag?.documentId ?? null;

const nestedMorphDocumentId = (container: RelationContainer | null | undefined) =>
  container?.mto?.documentId ?? null;

describe('Document Service clone nested relation operation payloads', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-clone-nested-relation-operations',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        scaffoldServerScript(
          app,
          path.join(__dirname, 'server/clone-nested-relation-operations.js')
        );
        scaffoldContentType(app, tagModel);
        scaffoldComponent(app, relationContainerModel);
        scaffoldComponent(app, plainBlockModel);
        scaffoldContentType(app, productModel);
      },
    });
  });

  afterAll(stopAllServers);

  testInTransaction(
    'clone applies duplicate-form selected target for a relation inside a component',
    async () => {
      const originalTag = await createTag('Component Original Tag');
      const selectedTag = await createTag('Component Selected Tag');
      const product = await createProduct({
        data: {
          name: 'Component Source Product',
          details: {
            label: 'Source details',
            tag: { documentId: originalTag.documentId },
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Component Clone Product',
          details: {
            label: 'Cloned details',
            tag: {
              connect: [{ documentId: selectedTag.documentId }],
              disconnect: [{ documentId: originalTag.documentId }],
            },
          },
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneTagDocumentId: nestedTagDocumentId(clonedProduct.details),
        originalTagDocumentId: nestedTagDocumentId(originalProduct?.details),
      }).toEqual({
        cloneTagDocumentId: selectedTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected target for a relation inside a repeatable component',
    async () => {
      const originalTag = await createTag('Repeatable Component Original Tag');
      const selectedTag = await createTag('Repeatable Component Selected Tag');
      const product = await createProduct({
        data: {
          name: 'Repeatable Component Source Product',
          relatedItems: [
            {
              label: 'Source related item',
              tag: { documentId: originalTag.documentId },
            },
          ],
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Repeatable Component Clone Product',
          relatedItems: [
            {
              label: 'Cloned related item',
              tag: {
                connect: [{ documentId: selectedTag.documentId }],
                disconnect: [{ documentId: originalTag.documentId }],
              },
            },
          ],
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneTagDocumentId: nestedTagDocumentId(clonedProduct.relatedItems?.[0]),
        originalTagDocumentId: nestedTagDocumentId(originalProduct?.relatedItems?.[0]),
      }).toEqual({
        cloneTagDocumentId: selectedTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected target for a relation inside a dynamic-zone block',
    async () => {
      const originalTag = await createTag('Dynamic Zone Original Tag');
      const selectedTag = await createTag('Dynamic Zone Selected Tag');
      const product = await createProduct({
        data: {
          name: 'Dynamic Zone Source Product',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Source section',
              tag: { documentId: originalTag.documentId },
            },
          ],
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Dynamic Zone Clone Product',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Cloned section',
              tag: {
                connect: [{ documentId: selectedTag.documentId }],
                disconnect: [{ documentId: originalTag.documentId }],
              },
            },
          ],
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneTagDocumentId: nestedTagDocumentId(clonedProduct.sections?.[0]),
        originalTagDocumentId: nestedTagDocumentId(originalProduct?.sections?.[0]),
      }).toEqual({
        cloneTagDocumentId: selectedTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected targets for relations inside a component and dynamic-zone block in one request',
    async () => {
      const originalComponentTag = await createTag('Combined Component Original Tag');
      const selectedComponentTag = await createTag('Combined Component Selected Tag');
      const originalDynamicZoneTag = await createTag('Combined Dynamic Zone Original Tag');
      const selectedDynamicZoneTag = await createTag('Combined Dynamic Zone Selected Tag');
      const product = await createProduct({
        data: {
          name: 'Combined Source Product',
          details: {
            label: 'Source details',
            tag: { documentId: originalComponentTag.documentId },
          },
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Source section',
              tag: { documentId: originalDynamicZoneTag.documentId },
            },
          ],
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Combined Clone Product',
          details: {
            label: 'Cloned details',
            tag: {
              connect: [{ documentId: selectedComponentTag.documentId }],
              disconnect: [{ documentId: originalComponentTag.documentId }],
            },
          },
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Cloned section',
              tag: {
                connect: [{ documentId: selectedDynamicZoneTag.documentId }],
                disconnect: [{ documentId: originalDynamicZoneTag.documentId }],
              },
            },
          ],
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneComponentTagDocumentId: nestedTagDocumentId(clonedProduct.details),
        cloneDynamicZoneTagDocumentId: nestedTagDocumentId(clonedProduct.sections?.[0]),
        originalComponentTagDocumentId: nestedTagDocumentId(originalProduct?.details),
        originalDynamicZoneTagDocumentId: nestedTagDocumentId(originalProduct?.sections?.[0]),
      }).toEqual({
        cloneComponentTagDocumentId: selectedComponentTag.documentId,
        cloneDynamicZoneTagDocumentId: selectedDynamicZoneTag.documentId,
        originalComponentTagDocumentId: originalComponentTag.documentId,
        originalDynamicZoneTagDocumentId: originalDynamicZoneTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone preserves a relation inside a component for empty duplicate-form operations',
    async () => {
      const originalTag = await createTag('Empty Component Operations Original Tag');
      const product = await createProduct({
        data: {
          name: 'Empty Component Operations Source Product',
          details: {
            label: 'Source details',
            tag: { documentId: originalTag.documentId },
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Empty Component Operations Clone Product',
          details: {
            label: 'Cloned details',
            tag: {
              connect: [],
              disconnect: [],
            },
          },
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneTagDocumentId: nestedTagDocumentId(clonedProduct.details),
        originalTagDocumentId: nestedTagDocumentId(originalProduct?.details),
      }).toEqual({
        cloneTagDocumentId: originalTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone preserves a relation inside a dynamic-zone block for empty duplicate-form operations',
    async () => {
      const originalTag = await createTag('Empty Dynamic Zone Operations Original Tag');
      const product = await createProduct({
        data: {
          name: 'Empty Dynamic Zone Operations Source Product',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Source section',
              tag: { documentId: originalTag.documentId },
            },
          ],
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Empty Dynamic Zone Operations Clone Product',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Cloned section',
              tag: {
                connect: [],
                disconnect: [],
              },
            },
          ],
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneTagDocumentId: nestedTagDocumentId(clonedProduct.sections?.[0]),
        originalTagDocumentId: nestedTagDocumentId(originalProduct?.sections?.[0]),
      }).toEqual({
        cloneTagDocumentId: originalTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected target for a useJoinTable:false relation inside a component',
    async () => {
      const originalTag = await createTag('Inline Component Original Tag');
      const selectedTag = await createTag('Inline Component Selected Tag');
      await documents(ctx.server, TAG_UID, 'publish', { documentId: selectedTag.documentId });
      const selectedDraftRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: selectedTag.documentId, publishedAt: null },
      });
      const selectedPublishedRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: selectedTag.documentId, publishedAt: { $ne: null } },
      });
      const product = await createProduct({
        data: {
          name: 'Inline Component Source Product',
          details: {
            label: 'Source details',
            legacyTag: originalTag.id,
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Inline Component Clone Product',
          details: {
            label: 'Cloned details',
            legacyTag: {
              connect: [{ documentId: selectedTag.documentId }],
              disconnect: [{ documentId: originalTag.documentId }],
            },
          },
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];
      const componentMeta = await getMetadata(RELATION_CONTAINER_UID);
      const tagColumn = componentMeta.attributes.legacyTag?.joinColumn?.name;
      const clonedComponentRow = await getRow(componentMeta.tableName, clonedProduct.details?.id, [
        tagColumn!,
      ]);

      expect({
        cloneLegacyTagDocumentId: nestedLegacyTagDocumentId(clonedProduct.details),
        originalLegacyTagDocumentId: nestedLegacyTagDocumentId(originalProduct?.details),
        storedTagId: clonedComponentRow?.[tagColumn!] ?? null,
      }).toEqual({
        cloneLegacyTagDocumentId: selectedTag.documentId,
        originalLegacyTagDocumentId: originalTag.documentId,
        storedTagId: selectedDraftRow?.id,
      });
      expect(selectedDraftRow?.id).not.toBe(selectedPublishedRow?.id);
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected target for a morphToOne relation inside a component',
    async () => {
      const originalTag = await createTag('Morph Component Original Tag');
      const selectedTag = await createTag('Morph Component Selected Tag');
      await documents(ctx.server, TAG_UID, 'publish', { documentId: selectedTag.documentId });
      const originalTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: originalTag.documentId, publishedAt: null },
      });
      const selectedTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: selectedTag.documentId, publishedAt: null },
      });
      const selectedPublishedTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: selectedTag.documentId, publishedAt: { $ne: null } },
      });

      const product = await createProduct({
        data: {
          name: 'Morph Component Source Product',
          details: {
            label: 'Source details',
            mto: { id: originalTagRow!.id, __type: TAG_UID },
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Morph Component Clone Product',
          details: {
            label: 'Cloned details',
            mto: {
              connect: [{ documentId: selectedTag.documentId, __type: TAG_UID }],
              disconnect: [{ id: originalTagRow!.id, __type: TAG_UID }],
            },
          },
        },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];
      const componentMeta = await getMetadata(RELATION_CONTAINER_UID);
      const morphColumn = componentMeta.attributes.mto?.morphColumn;
      const clonedComponentRow = await getRow(componentMeta.tableName, clonedProduct.details?.id, [
        morphColumn!.idColumn.name,
        morphColumn!.typeColumn.name,
      ]);

      expect({
        cloneMorphDocumentId: nestedMorphDocumentId(clonedProduct.details),
        originalMorphDocumentId: nestedMorphDocumentId(originalProduct?.details),
        storedMorphId: clonedComponentRow?.[morphColumn!.idColumn.name] ?? null,
        storedMorphType: clonedComponentRow?.[morphColumn!.typeColumn.name] ?? null,
      }).toEqual({
        cloneMorphDocumentId: selectedTag.documentId,
        originalMorphDocumentId: originalTag.documentId,
        storedMorphId: selectedTagRow?.id,
        storedMorphType: TAG_UID,
      });
      expect(selectedTagRow?.id).not.toBe(selectedPublishedTagRow?.id);
    }
  );

  testInTransaction(
    'clone preserves an inline relation inside a component when disconnect does not match',
    async () => {
      const originalTag = await createTag('Unmatched Component Original Tag');
      const unrelatedTag = await createTag('Unmatched Component Unrelated Tag');
      const product = await createProduct({
        data: {
          name: 'Unmatched Component Source Product',
          details: {
            label: 'Source details',
            legacyTag: originalTag.id,
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Unmatched Component Clone Product',
          details: {
            label: 'Cloned details',
            legacyTag: {
              disconnect: [{ documentId: unrelatedTag.documentId }],
            },
          },
        },
        populate,
      });

      const clonedProduct = result.entries[0];

      expect(nestedLegacyTagDocumentId(clonedProduct.details)).toBe(originalTag.documentId);
    }
  );

  testInTransaction(
    'clone preserves an inline relation inside a dynamic-zone block when disconnect does not match',
    async () => {
      const originalTag = await createTag('Unmatched Dynamic Zone Original Tag');
      const unrelatedTag = await createTag('Unmatched Dynamic Zone Unrelated Tag');
      const product = await createProduct({
        data: {
          name: 'Unmatched Dynamic Zone Source Product',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Source section',
              legacyTag: originalTag.id,
            },
          ],
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Unmatched Dynamic Zone Clone Product',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Cloned section',
              legacyTag: {
                disconnect: [{ documentId: unrelatedTag.documentId }],
              },
            },
          ],
        },
        populate,
      });

      const clonedProduct = result.entries[0];

      expect(nestedLegacyTagDocumentId(clonedProduct.sections?.[0])).toBe(originalTag.documentId);
    }
  );

  testInTransaction(
    'clone preserves a morphToOne relation inside a component when disconnect does not match',
    async () => {
      const originalTag = await createTag('Unmatched Morph Original Tag');
      const unrelatedTag = await createTag('Unmatched Morph Unrelated Tag');
      const originalTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: originalTag.documentId, publishedAt: null },
      });
      const product = await createProduct({
        data: {
          name: 'Unmatched Morph Source Product',
          details: {
            label: 'Source details',
            mto: { id: originalTagRow!.id, __type: TAG_UID },
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: {
          name: 'Unmatched Morph Clone Product',
          details: {
            label: 'Cloned details',
            mto: {
              disconnect: [{ documentId: unrelatedTag.documentId, __type: TAG_UID }],
            },
          },
        },
        populate,
      });

      const clonedProduct = result.entries[0];

      expect(nestedMorphDocumentId(clonedProduct.details)).toBe(originalTag.documentId);
    }
  );

  testInTransaction(
    'clone removes a component that holds a populated morphToOne without copying it',
    async () => {
      const originalTag = await createTag('Removed Component Populated Morph');
      const originalTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: originalTag.documentId, publishedAt: null },
      });
      const product = await createProduct({
        data: {
          name: 'Removed Component Populated Morph Source',
          details: {
            label: 'Source details',
            mto: { id: originalTagRow!.id, __type: TAG_UID },
          },
        },
        populate,
      });

      const result = await cloneProduct({
        documentId: product.documentId,
        data: { details: null },
        populate,
      });

      const originalProduct = await findProduct(product.documentId);
      const clonedProduct = result.entries[0];

      expect({
        cloneDetails: clonedProduct.details ?? null,
        originalMorphDocumentId: nestedMorphDocumentId(originalProduct?.details),
      }).toEqual({
        cloneDetails: null,
        originalMorphDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction('clone removes a component whose morphToOne is null', async () => {
    const product = await createProduct({
      data: {
        name: 'Removed Component Null Morph Source',
        details: {
          label: 'Source details',
          mto: null,
        },
      },
      populate,
    });

    const result = await cloneProduct({
      documentId: product.documentId,
      data: { details: null },
      populate,
    });

    const originalProduct = await findProduct(product.documentId);
    const clonedProduct = result.entries[0];

    expect({
      cloneDetails: clonedProduct.details ?? null,
      originalDetailsLabel: originalProduct?.details?.label ?? null,
      originalMorphDocumentId: nestedMorphDocumentId(originalProduct?.details),
    }).toEqual({
      cloneDetails: null,
      originalDetailsLabel: 'Source details',
      originalMorphDocumentId: null,
    });
  });

  testInTransaction(
    'clone does not copy a morph onto another row when a dynamic zone block changes component',
    async () => {
      const victimTag = await createTag('Zone Swap Victim Tag');
      const sourceTag = await createTag('Zone Swap Source Tag');
      const victimTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: victimTag.documentId, publishedAt: null },
      });
      const sourceTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: sourceTag.documentId, publishedAt: null },
      });

      const victim = await createProduct({
        data: {
          name: 'Zone Swap Victim',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Victim block',
              mto: { id: victimTagRow!.id, __type: TAG_UID },
            },
          ],
        },
        populate,
      });
      const source = await createProduct({
        data: {
          name: 'Zone Swap Source',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Source block',
              mto: { id: sourceTagRow!.id, __type: TAG_UID },
            },
          ],
        },
        populate,
      });

      const componentMeta = await getMetadata(RELATION_CONTAINER_UID);
      const { morphColumn } = componentMeta.attributes.mto!;
      const idColumn = morphColumn!.idColumn.name;
      const typeColumn = morphColumn!.typeColumn.name;
      const readMorph = async (id: Data.ID) => {
        const row = await getRow(componentMeta.tableName, id, [idColumn, typeColumn]);

        return {
          morphId: row?.[idColumn] ?? null,
          morphType: row?.[typeColumn] ?? null,
        };
      };

      const victimBlock = victim.sections?.[0];
      const sourceBlock = source.sections?.[0];
      const victimBefore = await readMorph(victimBlock!.id!);
      const sourceBefore = await readMorph(sourceBlock!.id!);

      // Component ids are per table. Pad the replacement component so the clone
      // block id equals the victim row id; that is the row a bad copy would update.
      const plainMeta = await getMetadata(PLAIN_BLOCK_UID);
      const plainMax = await runInServer<{ maxId: number | string | null } | null>(
        ctx.server,
        SCRIPT,
        'maxId',
        { table: plainMeta.tableName }
      );
      let nextPlainId = Number(plainMax?.maxId ?? 0) + 1;
      let pad = 0;
      while (nextPlainId < Number(victimBlock!.id!)) {
        pad += 1;
        await createProduct({
          data: {
            name: `Zone swap pad ${pad}`,
            sections: [{ __component: PLAIN_BLOCK_UID, label: 'pad' }],
          },
        });
        nextPlainId += 1;
      }

      const result = await cloneProduct({
        documentId: source.documentId,
        data: {
          name: 'Zone Swap Clone',
          sections: [{ __component: PLAIN_BLOCK_UID, label: 'Replaced block' }],
        },
        populate,
      });

      const clonedProduct = result.entries[0];
      const cloneBlock = clonedProduct.sections?.[0];
      const victimAfter = await readMorph(victimBlock!.id!);
      const sourceAfter = await readMorph(sourceBlock!.id!);

      expect({
        victimId: victimBlock?.id ?? null,
        cloneBlockId: cloneBlock?.id ?? null,
        cloneComponent: cloneBlock?.__component ?? null,
        victimMorphBefore: victimBefore.morphId,
        victimMorphAfter: victimAfter.morphId,
        victimTypeAfter: victimAfter.morphType,
        sourceMorphBefore: sourceBefore.morphId,
        sourceMorphAfter: sourceAfter.morphId,
        sourceTypeAfter: sourceAfter.morphType,
      }).toEqual({
        // The new block is the first row of its own table, so its id matches the
        // first relation-container row. A wrong write lands on that victim.
        victimId: victimBlock?.id,
        cloneBlockId: victimBlock?.id,
        cloneComponent: PLAIN_BLOCK_UID,
        victimMorphBefore: victimTagRow?.id,
        victimMorphAfter: victimTagRow?.id,
        victimTypeAfter: TAG_UID,
        sourceMorphBefore: sourceTagRow?.id,
        sourceMorphAfter: sourceTagRow?.id,
        sourceTypeAfter: TAG_UID,
      });
    }
  );

  testInTransaction(
    'clone restores the source morph onto a replaced dynamic zone block when disconnect does not match',
    async () => {
      const decoyTag = await createTag('Zone swap decoy morph');
      const sourceTag = await createTag('Zone swap kept morph');
      const unrelatedTag = await createTag('Zone swap unrelated morph');
      const decoyTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: decoyTag.documentId, publishedAt: null },
      });
      const sourceTagRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: sourceTag.documentId, publishedAt: null },
      });

      const decoy = await createProduct({
        data: {
          name: 'Zone swap plain decoy',
          sections: [
            {
              __component: PLAIN_BLOCK_UID,
              label: 'Decoy block',
              mto: { id: decoyTagRow!.id, __type: TAG_UID },
            },
          ],
        },
        populate,
      });
      const source = await createProduct({
        data: {
          name: 'Zone swap restore source',
          sections: [
            {
              __component: RELATION_CONTAINER_UID,
              label: 'Source block',
              mto: { id: sourceTagRow!.id, __type: TAG_UID },
            },
          ],
        },
        populate,
      });

      const plainMeta = await getMetadata(PLAIN_BLOCK_UID);
      const { morphColumn } = plainMeta.attributes.mto!;
      const idColumn = morphColumn!.idColumn.name;
      const typeColumn = morphColumn!.typeColumn.name;
      const readPlainMorph = async (id: Data.ID) => {
        const row = await getRow(plainMeta.tableName, id, [idColumn, typeColumn]);

        return {
          morphId: row?.[idColumn] ?? null,
          morphType: row?.[typeColumn] ?? null,
        };
      };

      const decoyBlock = decoy.sections?.[0];
      const decoyBefore = await readPlainMorph(decoyBlock!.id!);

      const result = await cloneProduct({
        documentId: source.documentId,
        data: {
          name: 'Zone swap restore clone',
          sections: [
            {
              __component: PLAIN_BLOCK_UID,
              label: 'Replaced block',
              mto: {
                disconnect: [{ documentId: unrelatedTag.documentId, __type: TAG_UID }],
              },
            },
          ],
        },
        populate,
      });

      const cloneBlock = result.entries[0].sections?.[0];
      const decoyAfter = await readPlainMorph(decoyBlock!.id!);
      const cloneMorph = await readPlainMorph(cloneBlock!.id!);

      expect({
        decoyMorphBefore: decoyBefore.morphId,
        decoyMorphAfter: decoyAfter.morphId,
        decoyTypeAfter: decoyAfter.morphType,
        cloneMorphId: cloneMorph.morphId,
        cloneMorphType: cloneMorph.morphType,
        cloneComponent: cloneBlock?.__component ?? null,
      }).toEqual({
        decoyMorphBefore: decoyTagRow?.id,
        decoyMorphAfter: decoyTagRow?.id,
        decoyTypeAfter: TAG_UID,
        cloneMorphId: sourceTagRow?.id,
        cloneMorphType: TAG_UID,
        cloneComponent: PLAIN_BLOCK_UID,
      });
    }
  );

  testInTransaction('clone relation copy throws when a nested owner has no id', async () => {
    await expect(
      applyDeferredCloneRelationCopies(
        PRODUCT_UID,
        1,
        2,
        { details: { id: 10 } },
        { details: { label: 'missing id' } },
        [
          {
            schemaUid: RELATION_CONTAINER_UID,
            attributeName: 'mto',
            kind: 'morphToOne',
            ownerPath: 'details',
          },
        ]
      )
    ).rejects.toThrow('Unable to resolve clone relation owner for "mto" at path "details"');
  });
});
