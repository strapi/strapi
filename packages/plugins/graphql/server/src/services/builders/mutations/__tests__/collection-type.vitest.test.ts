import { describe, expect, it, vi } from 'vitest';

import { makeSchema, objectType, plugin, stringArg } from 'nexus';

import createCollectionTypeMutations from '../collection-type';

/**
 * The i18n plugin adds a `locale` argument to every query and mutation field of a
 * localized content type (see @strapi/i18n server graphql register). The delete
 * resolver must forward it to the document service, like create/update do,
 * otherwise the default locale is deleted instead of the requested one.
 */
const buildDeleteField = (deleteDocument: ReturnType<typeof vi.fn>) => {
  const naming = {
    getCreateMutationTypeName: () => 'createArticle',
    getUpdateMutationTypeName: () => 'updateArticle',
    getDeleteMutationTypeName: () => 'deleteArticle',
    getContentTypeInputName: () => 'ArticleInput',
    getTypeName: () => 'Article',
  };

  const extension = {
    use: vi.fn(),
    shadowCRUD: () => ({
      isActionEnabled: (action: string) => action === 'delete',
    }),
  };

  const services: Record<string, unknown> = {
    utils: { naming },
    internals: { args: {} },
    extension,
    constants: { DELETE_MUTATION_RESPONSE_TYPE_NAME: 'DeleteMutationResponse' },
  };

  const strapi = {
    plugin: () => ({
      service: (name: string) => services[name],
    }),
    documents: () => ({ delete: deleteDocument }),
    contentAPI: { sanitize: { input: vi.fn(async (data: unknown) => data) } },
  };

  const { buildCollectionTypeMutations } = createCollectionTypeMutations({
    strapi,
  } as never);

  const contentType = { uid: 'api::article.article', kind: 'collectionType' } as never;

  // Mirrors the i18n plugin: localized content types get a `locale` arg on
  // every Query/Mutation field.
  const localeArgPlugin = plugin({
    name: 'I18NLocaleArg',
    onAddOutputField(config) {
      if (config.parentType !== 'Mutation') {
        return;
      }

      config.args = { ...config.args, locale: stringArg() };
    },
  });

  const schema = makeSchema({
    types: [
      objectType({
        name: 'DeleteMutationResponse',
        definition(t) {
          t.nonNull.id('documentId');
        },
      }),
      buildCollectionTypeMutations(contentType),
    ],
    plugins: [localeArgPlugin],
    outputs: false,
  });

  const field = schema.getMutationType()?.getFields().deleteArticle;

  if (!field?.resolve) {
    throw new Error('deleteArticle mutation was not built');
  }

  return field;
};

describe('collection type delete mutation', () => {
  it('exposes the locale argument added for localized content types', () => {
    const field = buildDeleteField(vi.fn(async () => ({})));

    expect(field.args.map((arg) => arg.name).sort()).toEqual(['documentId', 'locale']);
  });

  it('forwards the locale argument to the document service', async () => {
    const deleteDocument = vi.fn(async () => ({}));
    const field = buildDeleteField(deleteDocument);

    const result = await field.resolve?.(
      {},
      { documentId: 'doc-1', locale: 'en' },
      {},
      {} as never
    );

    expect(result).toEqual({ documentId: 'doc-1' });
    expect(deleteDocument).toHaveBeenCalledWith({ documentId: 'doc-1', locale: 'en' });
  });

  it('forwards a wildcard locale to the document service', async () => {
    const deleteDocument = vi.fn(async () => ({}));
    const field = buildDeleteField(deleteDocument);

    await field.resolve?.({}, { documentId: 'doc-1', locale: '*' }, {}, {} as never);

    expect(deleteDocument).toHaveBeenCalledWith({ documentId: 'doc-1', locale: '*' });
  });

  it('deletes without a locale when none is given', async () => {
    const deleteDocument = vi.fn(async () => ({}));
    const field = buildDeleteField(deleteDocument);

    await field.resolve?.({}, { documentId: 'doc-1' }, {}, {} as never);

    expect(deleteDocument).toHaveBeenCalledWith({ documentId: 'doc-1' });
  });
});
