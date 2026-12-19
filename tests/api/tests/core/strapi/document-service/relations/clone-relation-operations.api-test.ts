/**
 * Clone must treat user-submitted relation operation payloads as replacements for the
 * original entry's populated relation data.
 */
// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createTestInTransaction, scaffoldDatabaseReset } from '../../utils/db-reset';

const SCRIPT = 'clone-relation-operations';

let ctx: TestApp;
const testInTransaction = createTestInTransaction(() => ctx.server);

const PRODUCT_UID: UID.ContentType = 'api::product.product';
const TAG_UID: UID.ContentType = 'api::tag.tag';
const CATEGORY_UID: UID.ContentType = 'api::clone-category.clone-category';
const MORPH_BOX_UID: UID.ContentType = 'api::clone-morph-box.clone-morph-box';
const PLAIN_UID: UID.ContentType = 'api::clone-plain.clone-plain';
const LOCALIZED_TAG_UID: UID.ContentType = 'api::localized-tag.localized-tag';
const FK_OWNER_UID: UID.ContentType = 'api::clone-fk-owner.clone-fk-owner';
const FK_INVERSE_UID: UID.ContentType = 'api::clone-fk-inverse.clone-fk-inverse';

type Entry = {
  id: Data.ID;
  documentId: Data.DocumentID;
};

type CloneResult<T = Entry> = {
  documentId: Data.DocumentID;
  entries: Array<T & Entry>;
};

type ProductWithTags = {
  tag?: {
    documentId?: Data.DocumentID;
  } | null;
  legacyTag?: {
    documentId?: Data.DocumentID;
  } | null;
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

const productModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
      inversedBy: 'product',
    },
    legacyTag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
      useJoinTable: false,
    },
  },
  pluginOptions: {
    i18n: {
      localized: true,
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
    product: {
      type: 'relation',
      relation: 'oneToOne',
      target: PRODUCT_UID,
      mappedBy: 'tag',
    },
  },
  draftAndPublish: true,
  displayName: 'Tag',
  singularName: 'tag',
  pluralName: 'tags',
};

const categoryModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    parentCategory: {
      type: 'relation',
      relation: 'manyToOne',
      target: CATEGORY_UID,
      inversedBy: 'subcategories',
    },
    subcategories: {
      type: 'relation',
      relation: 'oneToMany',
      target: CATEGORY_UID,
      mappedBy: 'parentCategory',
    },
  },
  draftAndPublish: true,
  displayName: 'Clone category',
  singularName: 'clone-category',
  pluralName: 'clone-categories',
};

const morphBoxModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    mto: { type: 'relation', relation: 'morphToOne' },
  },
  draftAndPublish: true,
  displayName: 'Clone morph box',
  singularName: 'clone-morph-box',
  pluralName: 'clone-morph-boxes',
};

const plainModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    tag: {
      type: 'relation',
      relation: 'oneToOne',
      target: TAG_UID,
      useJoinTable: false,
    },
    mto: { type: 'relation', relation: 'morphToOne' },
    localizedTag: {
      type: 'relation',
      relation: 'oneToOne',
      target: LOCALIZED_TAG_UID,
      useJoinTable: false,
    },
  },
  draftAndPublish: false,
  displayName: 'Clone plain',
  singularName: 'clone-plain',
  pluralName: 'clone-plains',
};

const localizedTagModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
  },
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  draftAndPublish: false,
  displayName: 'Localized tag',
  singularName: 'localized-tag',
  pluralName: 'localized-tags',
};

const fkOwnerModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    inverse: {
      type: 'relation',
      relation: 'oneToOne',
      target: FK_INVERSE_UID,
      inversedBy: 'owner',
      useJoinTable: false,
    },
  },
  draftAndPublish: false,
  displayName: 'Clone FK owner',
  singularName: 'clone-fk-owner',
  pluralName: 'clone-fk-owners',
};

const fkInverseModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    owner: {
      type: 'relation',
      relation: 'oneToOne',
      target: FK_OWNER_UID,
      mappedBy: 'inverse',
      useJoinTable: false,
    },
  },
  draftAndPublish: false,
  displayName: 'Clone FK inverse',
  singularName: 'clone-fk-inverse',
  pluralName: 'clone-fk-inverses',
};

const getMetadata = (uid: UID.ContentType) =>
  runInServer<Metadata>(ctx.server, SCRIPT, 'metadata', { uid });

const getRow = (table: string, id: Data.ID, columns: string[]) =>
  runInServer<Record<string, unknown> | null>(ctx.server, SCRIPT, 'row', { table, id, columns });

const createTag = (name: string) =>
  documents<Entry>(ctx.server, TAG_UID, 'create', { data: { name } });

const relationDocumentId = (
  product: ProductWithTags | null | undefined,
  attribute: keyof ProductWithTags
) => product?.[attribute]?.documentId ?? null;

const createTaggedProduct = async (productName: string, tagName: string) => {
  const tag = await createTag(tagName);

  const product = await documents<Entry & ProductWithTags>(ctx.server, PRODUCT_UID, 'create', {
    locale: 'en',
    data: {
      name: productName,
      tag: { documentId: tag.documentId },
    },
    populate: { tag: true },
  });

  expect(product.tag).toMatchObject({ documentId: tag.documentId });

  return { product, tag };
};

const createLegacyTaggedProduct = async (productName: string, tagName: string) => {
  const tag = await createTag(tagName);

  const product = await documents<Entry & ProductWithTags>(ctx.server, PRODUCT_UID, 'create', {
    locale: 'en',
    data: {
      name: productName,
      legacyTag: tag.id,
    },
    populate: { legacyTag: true },
  });

  expect(product.legacyTag).toMatchObject({ documentId: tag.documentId });

  return { product, tag };
};

const findProductWithTags = (documentId: Data.DocumentID) =>
  documents<ProductWithTags | null>(ctx.server, PRODUCT_UID, 'findOne', {
    documentId,
    locale: 'en',
    populate: { tag: true, legacyTag: true },
  });

const readPlainRelation = async (entryId: Data.ID, attributeName: 'tag' | 'mto') => {
  const meta = await getMetadata(PLAIN_UID);
  const attribute = meta.attributes[attributeName];
  const idColumn =
    attributeName === 'tag' ? attribute?.joinColumn?.name : attribute?.morphColumn?.idColumn?.name;
  const typeColumn = attribute?.morphColumn?.typeColumn?.name;
  const columns = [idColumn!, ...(typeColumn ? [typeColumn] : [])];
  const row = await getRow(meta.tableName, entryId, columns);

  return {
    id: row?.[idColumn!] ?? null,
    type: typeColumn ? (row?.[typeColumn] ?? null) : null,
  };
};

describe('Document Service clone relation operation payloads', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-clone-relation-operations',
      scaffold(app) {
        scaffoldDatabaseReset(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/clone-relation-operations.js'));
        [
          tagModel,
          productModel,
          categoryModel,
          morphBoxModel,
          localizedTagModel,
          plainModel,
          fkInverseModel,
          fkOwnerModel,
        ].forEach((model) => scaffoldContentType(app, model));
      },
    });
  });

  afterAll(stopAllServers);

  testInTransaction(
    'clone applies duplicate-form disconnect for a top-level oneToOne relation',
    async () => {
      const { product, tag } = await createTaggedProduct(
        'Disconnect Source Product',
        'Disconnect Original Tag'
      );

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Disconnect Clone without tag',
            tag: {
              connect: [],
              disconnect: [{ documentId: tag.documentId }],
            },
          },
          populate: { tag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneTagDocumentId: relationDocumentId(result.entries[0], 'tag'),
        originalTagDocumentId: relationDocumentId(originalProduct, 'tag'),
      }).toEqual({
        cloneTagDocumentId: null,
        originalTagDocumentId: tag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected target for a top-level oneToOne relation',
    async () => {
      const { product, tag: originalTag } = await createTaggedProduct(
        'Replace Source Product',
        'Replace Original Tag'
      );
      const selectedTag = await createTag('Replace Selected Tag');

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Replace Clone with selected tag',
            tag: {
              connect: [{ documentId: selectedTag.documentId }],
              disconnect: [{ documentId: originalTag.documentId }],
            },
          },
          populate: { tag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneTagDocumentId: relationDocumentId(result.entries[0], 'tag'),
        originalTagDocumentId: relationDocumentId(originalProduct, 'tag'),
      }).toEqual({
        cloneTagDocumentId: selectedTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone preserves a top-level oneToOne relation for empty duplicate-form operations',
    async () => {
      const { product, tag } = await createTaggedProduct(
        'Empty Operations Source Product',
        'Empty Operations Original Tag'
      );

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Empty Operations Clone',
            tag: {
              connect: [],
              disconnect: [],
            },
          },
          populate: { tag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneTagDocumentId: relationDocumentId(result.entries[0], 'tag'),
        originalTagDocumentId: relationDocumentId(originalProduct, 'tag'),
      }).toEqual({
        cloneTagDocumentId: tag.documentId,
        originalTagDocumentId: tag.documentId,
      });
    }
  );

  testInTransaction(
    'clone preserves an omitted top-level oneToOne relation when changing scalar data',
    async () => {
      const { product, tag } = await createTaggedProduct(
        'Omitted Relation Source Product',
        'Omitted Relation Original Tag'
      );

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Omitted Relation Clone',
          },
          populate: { tag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneTagDocumentId: relationDocumentId(result.entries[0], 'tag'),
        originalTagDocumentId: relationDocumentId(originalProduct, 'tag'),
      }).toEqual({
        cloneTagDocumentId: tag.documentId,
        originalTagDocumentId: tag.documentId,
      });
    }
  );

  testInTransaction(
    'clone returns the draft with an unchanged oneToOne relation when status is published',
    async () => {
      const { product, tag } = await createTaggedProduct(
        'Published Status Source Product',
        'Published Status Original Tag'
      );

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          status: 'published',
          data: {
            name: 'Published Status Clone',
          },
          populate: { tag: true },
        }
      );

      const clonedProduct: ProductWithTags | null = result.entries[0];
      const persistedDraft = result.documentId
        ? await documents<ProductWithTags | null>(ctx.server, PRODUCT_UID, 'findOne', {
            documentId: result.documentId,
            locale: 'en',
            status: 'draft',
            populate: { tag: true },
          })
        : undefined;
      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneDocumentId: result.documentId ?? null,
        cloneTagDocumentId: relationDocumentId(clonedProduct ?? undefined, 'tag'),
        persistedDraftTagDocumentId: relationDocumentId(persistedDraft, 'tag'),
        originalTagDocumentId: relationDocumentId(originalProduct, 'tag'),
      }).toEqual({
        cloneDocumentId: expect.any(String),
        cloneTagDocumentId: tag.documentId,
        persistedDraftTagDocumentId: tag.documentId,
        originalTagDocumentId: tag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies set for a top-level oneToOne relation without changing the original',
    async () => {
      const { product, tag: originalTag } = await createTaggedProduct(
        'Set Operation Source Product',
        'Set Operation Original Tag'
      );
      const selectedTag = await createTag('Set Operation Selected Tag');

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Set Operation Clone',
            tag: {
              set: [{ documentId: selectedTag.documentId }],
            },
          },
          populate: { tag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneTagDocumentId: relationDocumentId(result.entries[0], 'tag'),
        originalTagDocumentId: relationDocumentId(originalProduct, 'tag'),
      }).toEqual({
        cloneTagDocumentId: selectedTag.documentId,
        originalTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form disconnect for a useJoinTable:false oneToOne relation',
    async () => {
      const { product, tag } = await createLegacyTaggedProduct(
        'Legacy Source Product',
        'Legacy Original Tag'
      );

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Legacy Clone without tag',
            legacyTag: {
              connect: [],
              disconnect: [{ documentId: tag.documentId }],
            },
          },
          populate: { legacyTag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneLegacyTagDocumentId: relationDocumentId(result.entries[0], 'legacyTag'),
        originalLegacyTagDocumentId: relationDocumentId(originalProduct, 'legacyTag'),
      }).toEqual({
        cloneLegacyTagDocumentId: null,
        originalLegacyTagDocumentId: tag.documentId,
      });
    }
  );

  testInTransaction(
    'clone applies duplicate-form selected target for a useJoinTable:false oneToOne relation',
    async () => {
      const { product, tag: originalTag } = await createLegacyTaggedProduct(
        'Legacy Selected Source Product',
        'Legacy Selected Original Tag'
      );
      const selectedTag = await createTag('Legacy Selected Tag');

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Legacy Selected Clone',
            legacyTag: {
              connect: [{ documentId: selectedTag.documentId }],
              disconnect: [{ documentId: originalTag.documentId }],
            },
          },
          populate: { legacyTag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneLegacyTagDocumentId: relationDocumentId(result.entries[0], 'legacyTag'),
        originalLegacyTagDocumentId: relationDocumentId(originalProduct, 'legacyTag'),
      }).toEqual({
        cloneLegacyTagDocumentId: selectedTag.documentId,
        originalLegacyTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone does not move subcategories from the original when the inverse oneToMany is unchanged',
    async () => {
      const parent = await documents<Entry>(ctx.server, CATEGORY_UID, 'create', {
        data: { name: 'Parent Category' },
      });
      const child = await documents<Entry>(ctx.server, CATEGORY_UID, 'create', {
        data: {
          name: 'Child Category',
          parentCategory: { documentId: parent.documentId },
        },
      });

      const result = await documents<
        CloneResult<{ subcategories?: Array<{ documentId?: Data.DocumentID }> }>
      >(ctx.server, CATEGORY_UID, 'clone', {
        documentId: parent.documentId,
        data: { name: 'Cloned Parent Category' },
        populate: { subcategories: true },
      });

      const original = await documents<{
        subcategories?: Array<{ documentId?: Data.DocumentID }>;
      } | null>(ctx.server, CATEGORY_UID, 'findOne', {
        documentId: parent.documentId,
        populate: { subcategories: true },
      });
      const clone = result.entries[0];

      expect({
        cloneSubcategoryCount: clone?.subcategories?.length ?? 0,
        originalSubcategoryDocumentIds: (original?.subcategories ?? []).map(
          (entry) => entry.documentId
        ),
        childStillOnOriginal: (original?.subcategories ?? []).some(
          (entry) => entry.documentId === child.documentId
        ),
      }).toEqual({
        cloneSubcategoryCount: 0,
        originalSubcategoryDocumentIds: [child.documentId],
        childStillOnOriginal: true,
      });
    }
  );

  testInTransaction('clone applies duplicate-form morphToOne disconnect', async () => {
    const targetB = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
      data: { name: 'Morph B' },
    });
    const targetBRow = await queryDb<Entry | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
      where: { documentId: targetB.documentId, publishedAt: null },
    });

    const source = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
      data: {
        name: 'Morph Source',
        mto: { id: targetBRow!.id, __type: MORPH_BOX_UID },
      },
      populate: { mto: true },
    });

    const result = await documents<CloneResult<{ mto?: { documentId?: Data.DocumentID } | null }>>(
      ctx.server,
      MORPH_BOX_UID,
      'clone',
      {
        documentId: source.documentId,
        data: {
          name: 'Morph Clone',
          mto: {
            disconnect: [{ id: targetBRow!.id, __type: MORPH_BOX_UID }],
          },
        },
        populate: { mto: true },
      }
    );

    const original = await documents<{ mto?: { documentId?: Data.DocumentID } | null } | null>(
      ctx.server,
      MORPH_BOX_UID,
      'findOne',
      {
        documentId: source.documentId,
        populate: { mto: true },
      }
    );

    const clone = result.entries[0];

    expect({
      cloneMorphTarget: clone?.mto?.documentId ?? null,
      originalMorphTarget: original?.mto?.documentId,
    }).toEqual({
      cloneMorphTarget: null,
      originalMorphTarget: targetB.documentId,
    });
  });

  testInTransaction('clone applies duplicate-form selected target for morphToOne', async () => {
    const targetA = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
      data: { name: 'Morph A' },
    });
    const targetB = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
      data: { name: 'Morph B Selected' },
    });
    const targetARow = await queryDb<Entry | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
      where: { documentId: targetA.documentId, publishedAt: null },
    });
    const targetBRow = await queryDb<Entry | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
      where: { documentId: targetB.documentId, publishedAt: null },
    });

    const source = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
      data: {
        name: 'Morph Selected Source',
        mto: { id: targetARow!.id, __type: MORPH_BOX_UID },
      },
      populate: { mto: true },
    });

    const result = await documents<CloneResult<{ mto?: { documentId?: Data.DocumentID } | null }>>(
      ctx.server,
      MORPH_BOX_UID,
      'clone',
      {
        documentId: source.documentId,
        data: {
          name: 'Morph Selected Clone',
          mto: {
            connect: [{ id: targetBRow!.id, __type: MORPH_BOX_UID }],
            disconnect: [{ id: targetARow!.id, __type: MORPH_BOX_UID }],
          },
        },
        populate: { mto: true },
      }
    );

    const original = await documents<{ mto?: { documentId?: Data.DocumentID } | null } | null>(
      ctx.server,
      MORPH_BOX_UID,
      'findOne',
      {
        documentId: source.documentId,
        populate: { mto: true },
      }
    );

    const clone = result.entries[0];

    expect({
      cloneMorphTarget: clone?.mto?.documentId ?? null,
      originalMorphTarget: original?.mto?.documentId,
    }).toEqual({
      cloneMorphTarget: targetB.documentId,
      originalMorphTarget: targetA.documentId,
    });
  });

  testInTransaction(
    'clone does not copy an inverse useJoinTable:false joinColumn as an FK',
    async () => {
      const inverse = await documents<Entry>(ctx.server, FK_INVERSE_UID, 'create', {
        data: { name: 'Inverse source' },
      });
      const owner = await documents<Entry>(ctx.server, FK_OWNER_UID, 'create', {
        data: {
          name: 'Owner source',
          inverse: inverse.id,
        },
        populate: { inverse: true },
      });

      const decoy = await documents<Entry>(ctx.server, FK_OWNER_UID, 'create', {
        data: { name: 'Decoy owner' },
      });

      const result = await documents<
        CloneResult<{ owner?: { documentId?: Data.DocumentID } | null }>
      >(ctx.server, FK_INVERSE_UID, 'clone', {
        documentId: inverse.documentId,
        data: { name: 'Inverse clone' },
        populate: { owner: true },
      });

      const original = await documents<{ owner?: { documentId?: Data.DocumentID } | null } | null>(
        ctx.server,
        FK_INVERSE_UID,
        'findOne',
        {
          documentId: inverse.documentId,
          populate: { owner: true },
        }
      );
      const clone = result.entries[0];

      const ownerMeta = await getMetadata(FK_OWNER_UID);
      const inverseColumn = ownerMeta.attributes.inverse?.joinColumn?.name;
      const decoyRow = await getRow(ownerMeta.tableName, decoy.id, [inverseColumn!]);

      expect({
        cloneOwnerDocumentId: clone?.owner?.documentId ?? null,
        originalOwnerDocumentId: original?.owner?.documentId,
        decoyInverseId: decoyRow?.[inverseColumn!] ?? null,
      }).toEqual({
        cloneOwnerDocumentId: null,
        originalOwnerDocumentId: owner.documentId,
        decoyInverseId: null,
      });
    }
  );

  testInTransaction(
    'clone copies an owning useJoinTable:false FK to keep the original target',
    async () => {
      const inverse = await documents<Entry>(ctx.server, FK_INVERSE_UID, 'create', {
        data: { name: 'Owned inverse' },
      });
      const owner = await documents<Entry>(ctx.server, FK_OWNER_UID, 'create', {
        data: {
          name: 'Owning source',
          inverse: inverse.id,
        },
        populate: { inverse: true },
      });

      const result = await documents<
        CloneResult<{ inverse?: { documentId?: Data.DocumentID } | null }>
      >(ctx.server, FK_OWNER_UID, 'clone', {
        documentId: owner.documentId,
        data: { name: 'Owning clone' },
        populate: { inverse: true },
      });

      const original = await documents<{
        inverse?: { documentId?: Data.DocumentID } | null;
      } | null>(ctx.server, FK_OWNER_UID, 'findOne', {
        documentId: owner.documentId,
        populate: { inverse: true },
      });
      const clone = result.entries[0];

      expect({
        cloneInverseDocumentId: clone?.inverse?.documentId ?? null,
        originalInverseDocumentId: original?.inverse?.documentId,
      }).toEqual({
        cloneInverseDocumentId: inverse.documentId,
        originalInverseDocumentId: inverse.documentId,
      });
    }
  );

  testInTransaction('clone honors connect status:published for an inline D&P target', async () => {
    const tag = await createTag('Published connect target');
    await documents(ctx.server, TAG_UID, 'publish', { documentId: tag.documentId });

    const draftRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
      where: { documentId: tag.documentId, publishedAt: null },
    });
    const publishedRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
      where: { documentId: tag.documentId, publishedAt: { $ne: null } },
    });

    expect(draftRow?.id).not.toBe(publishedRow?.id);

    const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
      data: { name: 'Plain source', tag: draftRow!.id },
    });

    const result = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
      documentId: source.documentId,
      data: {
        name: 'Plain clone',
        tag: {
          connect: [{ documentId: tag.documentId, status: 'published' }],
        },
      },
      populate: { tag: true },
    });

    const plainMeta = await getMetadata(PLAIN_UID);
    const tagColumn = plainMeta.attributes.tag?.joinColumn?.name;
    expect(tagColumn).toBeDefined();

    const cloneRow = await getRow(plainMeta.tableName, result.entries[0].id, [tagColumn!]);

    expect({
      storedTagId: cloneRow?.[tagColumn!] ?? null,
      publishedTagId: publishedRow?.id ?? null,
      draftTagId: draftRow?.id ?? null,
    }).toEqual({
      storedTagId: publishedRow?.id,
      publishedTagId: publishedRow?.id,
      draftTagId: draftRow?.id,
    });
  });

  testInTransaction(
    'clone uses the default locale for an inline relation from a non-localized source',
    async () => {
      const localizedTag = await documents<Entry>(ctx.server, LOCALIZED_TAG_UID, 'create', {
        locale: 'es',
        data: { name: 'Spanish only' },
      });
      const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
        data: { name: 'Plain localized source' },
      });

      await expect(
        documents(ctx.server, PLAIN_UID, 'clone', {
          documentId: source.documentId,
          data: {
            name: 'Plain localized clone',
            localizedTag: {
              connect: [{ documentId: localizedTag.documentId }],
            },
          },
        })
      ).rejects.toThrow('Unable to resolve relation target for clone relation update');
    }
  );

  testInTransaction(
    'clone keeps the current useJoinTable:false target when disconnect does not match',
    async () => {
      const { product, tag: originalTag } = await createLegacyTaggedProduct(
        'Unmatched disconnect source',
        'Unmatched disconnect original'
      );
      const unrelatedTag = await createTag('Unmatched disconnect other');

      const result = await documents<CloneResult<ProductWithTags>>(
        ctx.server,
        PRODUCT_UID,
        'clone',
        {
          documentId: product.documentId,
          locale: 'en',
          data: {
            name: 'Unmatched disconnect clone',
            legacyTag: {
              disconnect: [{ documentId: unrelatedTag.documentId }],
            },
          },
          populate: { legacyTag: true },
        }
      );

      const originalProduct = await findProductWithTags(product.documentId);

      expect({
        cloneLegacyTagDocumentId: relationDocumentId(result.entries[0], 'legacyTag'),
        originalLegacyTagDocumentId: relationDocumentId(originalProduct, 'legacyTag'),
      }).toEqual({
        cloneLegacyTagDocumentId: originalTag.documentId,
        originalLegacyTagDocumentId: originalTag.documentId,
      });
    }
  );

  testInTransaction(
    'clone keeps the current morphToOne target when disconnect does not match',
    async () => {
      const targetA = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
        data: { name: 'Morph keep A' },
      });
      const targetB = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
        data: { name: 'Morph other B' },
      });
      const targetARow = await queryDb<Entry | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
        where: { documentId: targetA.documentId, publishedAt: null },
      });
      const targetBRow = await queryDb<Entry | null>(ctx.server, MORPH_BOX_UID, 'findOne', {
        where: { documentId: targetB.documentId, publishedAt: null },
      });

      const source = await documents<Entry>(ctx.server, MORPH_BOX_UID, 'create', {
        data: {
          name: 'Morph unmatched source',
          mto: { id: targetARow!.id, __type: MORPH_BOX_UID },
        },
        populate: { mto: true },
      });

      const result = await documents<
        CloneResult<{ mto?: { documentId?: Data.DocumentID } | null }>
      >(ctx.server, MORPH_BOX_UID, 'clone', {
        documentId: source.documentId,
        data: {
          name: 'Morph unmatched clone',
          mto: {
            disconnect: [{ id: targetBRow!.id, __type: MORPH_BOX_UID }],
          },
        },
        populate: { mto: true },
      });

      const original = await documents<{ mto?: { documentId?: Data.DocumentID } | null } | null>(
        ctx.server,
        MORPH_BOX_UID,
        'findOne',
        {
          documentId: source.documentId,
          populate: { mto: true },
        }
      );
      const clone = result.entries[0];

      expect({
        cloneMorphTarget: clone?.mto?.documentId ?? null,
        originalMorphTarget: original?.mto?.documentId,
      }).toEqual({
        cloneMorphTarget: targetA.documentId,
        originalMorphTarget: targetA.documentId,
      });
    }
  );

  testInTransaction(
    'clone clears an inline FK when documentId disconnect matches the other publication row',
    async () => {
      const tag = await createTag('Draft row disconnect target');
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tag.documentId });
      const draftRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: tag.documentId, publishedAt: null },
      });
      const publishedRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: tag.documentId, publishedAt: { $ne: null } },
      });
      expect(draftRow?.id).not.toBe(publishedRow?.id);

      const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
        data: { name: 'Plain draft FK source', tag: draftRow!.id },
      });

      const result = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
        documentId: source.documentId,
        data: {
          name: 'Plain draft FK clone',
          tag: { disconnect: [{ documentId: tag.documentId }] },
        },
      });

      const cloneTag = await readPlainRelation(result.entries[0].id, 'tag');
      const sourceTag = await readPlainRelation(source.id, 'tag');

      expect({
        cloneTagId: cloneTag.id,
        sourceTagId: sourceTag.id,
        draftId: draftRow?.id ?? null,
        publishedId: publishedRow?.id ?? null,
      }).toEqual({
        cloneTagId: null,
        sourceTagId: draftRow?.id,
        draftId: draftRow?.id,
        publishedId: publishedRow?.id,
      });
    }
  );

  testInTransaction(
    'clone keeps an inline FK when disconnect names only the other publication status',
    async () => {
      const tag = await createTag('Status specific disconnect target');
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tag.documentId });
      const draftRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: tag.documentId, publishedAt: null },
      });

      const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
        data: { name: 'Plain status disconnect source', tag: draftRow!.id },
      });

      const result = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
        documentId: source.documentId,
        data: {
          name: 'Plain status disconnect clone',
          tag: { disconnect: [{ documentId: tag.documentId, status: 'published' }] },
        },
      });

      const cloneTag = await readPlainRelation(result.entries[0].id, 'tag');

      expect(cloneTag.id).toBe(draftRow?.id);
    }
  );

  testInTransaction(
    'clone clears a morphToOne when documentId disconnect matches the other publication row',
    async () => {
      const tag = await createTag('Morph draft row disconnect target');
      await documents(ctx.server, TAG_UID, 'publish', { documentId: tag.documentId });
      const draftRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
        where: { documentId: tag.documentId, publishedAt: null },
      });

      const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
        data: {
          name: 'Plain morph draft source',
          mto: { id: draftRow!.id, __type: TAG_UID },
        },
      });

      const result = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
        documentId: source.documentId,
        data: {
          name: 'Plain morph draft clone',
          mto: { disconnect: [{ documentId: tag.documentId, __type: TAG_UID }] },
        },
      });

      const cloneMorph = await readPlainRelation(result.entries[0].id, 'mto');
      const sourceMorph = await readPlainRelation(source.id, 'mto');

      expect({
        cloneMorphId: cloneMorph.id,
        cloneMorphType: cloneMorph.type,
        sourceMorphId: sourceMorph.id,
        sourceMorphType: sourceMorph.type,
      }).toEqual({
        cloneMorphId: null,
        cloneMorphType: null,
        sourceMorphId: draftRow?.id,
        sourceMorphType: TAG_UID,
      });
    }
  );

  testInTransaction('clone accepts a single object connect for an inline relation', async () => {
    const originalTag = await createTag('Object connect original');
    const selectedTag = await createTag('Object connect selected');
    const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
      data: { name: 'Object connect source', tag: originalTag.id },
    });

    const result = await documents<CloneResult<{ tag?: { documentId?: Data.DocumentID } | null }>>(
      ctx.server,
      PLAIN_UID,
      'clone',
      {
        documentId: source.documentId,
        data: {
          name: 'Object connect clone',
          tag: {
            connect: { documentId: selectedTag.documentId },
            disconnect: [{ documentId: originalTag.documentId }],
          },
        },
        populate: { tag: true },
      }
    );

    const original = await documents<{ tag?: { documentId?: Data.DocumentID } | null } | null>(
      ctx.server,
      PLAIN_UID,
      'findOne',
      {
        documentId: source.documentId,
        populate: { tag: true },
      }
    );
    const cloneTag = await readPlainRelation(result.entries[0].id, 'tag');

    expect({
      cloneTagDocumentId: result.entries[0].tag?.documentId,
      cloneTagId: cloneTag.id,
      originalTagDocumentId: original?.tag?.documentId,
    }).toEqual({
      cloneTagDocumentId: selectedTag.documentId,
      cloneTagId: selectedTag.id,
      originalTagDocumentId: originalTag.documentId,
    });
  });

  testInTransaction(
    'clone accepts a single object set and a single object disconnect',
    async () => {
      const originalTag = await createTag('Object set original');
      const selectedTag = await createTag('Object set selected');
      const disconnectSource = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
        data: { name: 'Object disconnect source', tag: originalTag.id },
      });
      const setSource = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
        data: { name: 'Object set source', tag: originalTag.id },
      });

      const disconnected = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
        documentId: disconnectSource.documentId,
        data: {
          name: 'Object disconnect clone',
          tag: { disconnect: { documentId: originalTag.documentId } },
        },
      });
      const replaced = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
        documentId: setSource.documentId,
        data: {
          name: 'Object set clone',
          tag: { set: { documentId: selectedTag.documentId } },
        },
      });

      const disconnectedTag = await readPlainRelation(disconnected.entries[0].id, 'tag');
      const replacedTag = await readPlainRelation(replaced.entries[0].id, 'tag');
      const originalTagRow = await readPlainRelation(setSource.id, 'tag');

      expect({
        disconnectedTagId: disconnectedTag.id,
        replacedTagId: replacedTag.id,
        sourceTagId: originalTagRow.id,
      }).toEqual({
        disconnectedTagId: null,
        replacedTagId: selectedTag.id,
        sourceTagId: originalTag.id,
      });
    }
  );

  testInTransaction('clone accepts a single object connect for a morphToOne', async () => {
    const originalTag = await createTag('Object morph original');
    const selectedTag = await createTag('Object morph selected');
    const originalRow = await queryDb<Entry | null>(ctx.server, TAG_UID, 'findOne', {
      where: { documentId: originalTag.documentId, publishedAt: null },
    });
    const source = await documents<Entry>(ctx.server, PLAIN_UID, 'create', {
      data: {
        name: 'Object morph source',
        mto: { id: originalRow!.id, __type: TAG_UID },
      },
    });

    const result = await documents<CloneResult>(ctx.server, PLAIN_UID, 'clone', {
      documentId: source.documentId,
      data: {
        name: 'Object morph clone',
        mto: {
          connect: { documentId: selectedTag.documentId, __type: TAG_UID },
        },
      },
    });

    const cloneMorph = await readPlainRelation(result.entries[0].id, 'mto');
    const sourceMorph = await readPlainRelation(source.id, 'mto');

    expect({
      cloneMorphId: cloneMorph.id,
      cloneMorphType: cloneMorph.type,
      sourceMorphId: sourceMorph.id,
    }).toEqual({
      cloneMorphId: selectedTag.id,
      cloneMorphType: TAG_UID,
      sourceMorphId: originalRow?.id,
    });
  });
});
