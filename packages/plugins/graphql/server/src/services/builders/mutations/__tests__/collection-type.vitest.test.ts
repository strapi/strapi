import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Context } from '../../../types';
import createCollectionTypeMutationsBuilder from '../collection-type';

const contentType = {
  uid: 'api::article.article',
  kind: 'collectionType',
  modelName: 'article',
} as any;

const documentsDelete = vi.fn();

const services: Record<string, any> = {
  utils: {
    naming: {
      getCreateMutationTypeName: () => 'createArticle',
      getUpdateMutationTypeName: () => 'updateArticle',
      getDeleteMutationTypeName: () => 'deleteArticle',
      getContentTypeInputName: () => 'ArticleInput',
      getTypeName: () => 'Article',
    },
  },
  internals: { args: { PublicationStatusArg: 'PublicationStatus' } },
  constants: { DELETE_MUTATION_RESPONSE_TYPE_NAME: 'DeleteMutationResponse' },
  extension: {
    use: vi.fn(),
    shadowCRUD: () => ({ isActionEnabled: (action: string) => action === 'delete' }),
  },
};

const strapi = {
  plugin: () => ({ service: (name: string) => services[name] }),
  documents: () => ({ delete: documentsDelete }),
} as any;

const getDeleteResolver = () => {
  const { buildCollectionTypeMutations } = createCollectionTypeMutationsBuilder({
    strapi,
  } as Context);
  const mutations = buildCollectionTypeMutations(contentType) as any;

  const fields: Record<string, any> = {};
  mutations.config.definition({
    field(name: string, config: any) {
      fields[name] = config;
    },
  });

  return fields.deleteArticle.resolve;
};

describe('collection type delete mutation', () => {
  beforeEach(() => {
    documentsDelete.mockReset();
  });

  it('passes the locale arg to the document service', async () => {
    const resolve = getDeleteResolver();

    const result = await resolve({}, { documentId: 'abc', locale: 'en' }, { state: {} });

    expect(documentsDelete).toHaveBeenCalledWith({ documentId: 'abc', locale: 'en' });
    expect(result).toEqual({ documentId: 'abc' });
  });

  it('passes the "*" locale to delete every locale', async () => {
    const resolve = getDeleteResolver();

    await resolve({}, { documentId: 'abc', locale: '*' }, { state: {} });

    expect(documentsDelete).toHaveBeenCalledWith({ documentId: 'abc', locale: '*' });
  });

  it('only passes the documentId when no locale is given', async () => {
    const resolve = getDeleteResolver();

    await resolve({}, { documentId: 'abc' }, { state: {} });

    expect(documentsDelete).toHaveBeenCalledWith({ documentId: 'abc' });
  });
});
