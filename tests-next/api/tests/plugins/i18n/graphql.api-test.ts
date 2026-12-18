import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  scaffoldDependency,
  stopAllServers,
} from '@strapi/tests-shared';

import { createClient, setupApp, type Response, type TestApp } from '../../helpers';

const RECIPE_UID: UID.ContentType = 'api::recipe.recipe';

const localized = { i18n: { localized: true } };

interface LocalizationAttributes {
  name: string;
  locale: string;
  publishedAt: string | null;
}

let ctx: TestApp;
let graphqlQuery: (body: { query: string; variables?: Record<string, unknown> }) => Promise<{
  statusCode: number;
  body: Response['body'];
}>;

describe('Test Graphql API create localization', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-graphql',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'recipe',
          displayName: 'Recipe',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            name: { type: 'string', pluginOptions: localized },
          },
        });
      },
      // The queries read the v4 response shape (`data { attributes }`)
      env: { STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE: 'true' },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });

    const rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });

    graphqlQuery = async (body) => {
      const res = await rq.post('/graphql', { body });
      return { statusCode: res.status, body: res.body };
    };
  });

  afterAll(stopAllServers);

  test('Create localization', async () => {
    const createResponse = await graphqlQuery({
      query: /* GraphQL */ `
        mutation createRecipe($data: RecipeInput!) {
          createRecipe(data: $data) {
            data {
              documentId
              attributes {
                name
                locale
              }
            }
          }
        }
      `,
      variables: {
        data: {
          name: 'Recipe Name',
        },
      },
    });

    expect(createResponse.statusCode).toBe(200);
    expect(createResponse.body).toMatchObject({
      data: {
        createRecipe: {
          data: {
            attributes: {
              name: 'Recipe Name',
              locale: 'en',
            },
          },
        },
      },
    });

    const recipeId = createResponse.body.data.createRecipe.data.documentId;

    const updateRecipeResponse = await graphqlQuery({
      query: /* GraphQL */ `
        mutation updateRecipe($documentId: ID!, $locale: I18NLocaleCode, $data: RecipeInput!) {
          updateRecipe(documentId: $documentId, locale: $locale, data: $data) {
            data {
              documentId
              attributes {
                name
                locale
              }
            }
          }
        }
      `,
      variables: {
        documentId: recipeId,
        locale: 'fr',
        data: {
          name: 'Recipe Name fr',
        },
      },
    });

    expect(updateRecipeResponse.statusCode).toBe(200);
    expect(updateRecipeResponse.body.data.updateRecipe).toMatchObject({
      data: {
        attributes: {
          name: 'Recipe Name fr',
          locale: 'fr',
        },
      },
    });
  });

  test('Localizations match the publication state of the parent entry', async () => {
    const englishRecipe = await documents<{ documentId: Data.DocumentID }>(
      ctx.server,
      RECIPE_UID,
      'create',
      {
        locale: 'en',
        status: 'published',
        data: {
          name: 'English published localization state',
        },
      }
    );

    await documents(ctx.server, RECIPE_UID, 'update', {
      documentId: englishRecipe.documentId,
      locale: 'fr',
      status: 'published',
      data: {
        name: 'French published localization state',
      },
    });

    await documents(ctx.server, RECIPE_UID, 'update', {
      documentId: englishRecipe.documentId,
      locale: 'en',
      data: {
        name: 'English draft localization state',
      },
    });

    await documents(ctx.server, RECIPE_UID, 'update', {
      documentId: englishRecipe.documentId,
      locale: 'fr',
      data: {
        name: 'French draft localization state',
      },
    });

    const response = await graphqlQuery({
      query: /* GraphQL */ `
        {
          live: recipes_connection(
            locale: "en"
            filters: { name: { eq: "English published localization state" } }
          ) {
            data {
              attributes {
                name
                publishedAt
                localizations {
                  data {
                    attributes {
                      name
                      locale
                      publishedAt
                    }
                  }
                }
              }
            }
          }

          draft: recipes_connection(
            locale: "en"
            status: DRAFT
            filters: { name: { eq: "English draft localization state" } }
          ) {
            data {
              attributes {
                name
                publishedAt
                localizations {
                  data {
                    attributes {
                      name
                      locale
                      publishedAt
                    }
                  }
                }
              }
            }
          }
        }
      `,
    });

    expect(response.statusCode).toBe(200);

    const live = response.body.data.live.data[0].attributes;
    const draft = response.body.data.draft.data[0].attributes;
    const liveLocalizations = live.localizations.map(
      (localization: { data: { attributes: LocalizationAttributes } }) =>
        localization.data.attributes
    );
    const draftLocalizations = draft.localizations.map(
      (localization: { data: { attributes: LocalizationAttributes } }) =>
        localization.data.attributes
    );

    expect(live).toMatchObject({
      name: 'English published localization state',
      publishedAt: expect.any(String),
    });
    expect(liveLocalizations).toEqual([
      {
        name: 'French published localization state',
        locale: 'fr',
        publishedAt: expect.any(String),
      },
    ]);

    expect(draft).toMatchObject({
      name: 'English draft localization state',
      publishedAt: null,
    });
    expect(draftLocalizations).toEqual([
      {
        name: 'French draft localization state',
        locale: 'fr',
        publishedAt: null,
      },
    ]);
  });

  describe('Delete localizations', () => {
    const createRecipeInEnglishAndFrench = async (name: string) => {
      const englishRecipe = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        RECIPE_UID,
        'create',
        {
          locale: 'en',
          status: 'published',
          data: { name: `${name} en` },
        }
      );

      await documents(ctx.server, RECIPE_UID, 'update', {
        documentId: englishRecipe.documentId,
        locale: 'fr',
        status: 'published',
        data: { name: `${name} fr` },
      });

      return englishRecipe.documentId;
    };

    const deleteRecipe = (variables: { documentId: Data.DocumentID; locale?: string }) => {
      return graphqlQuery({
        query: /* GraphQL */ `
          mutation deleteRecipe($documentId: ID!, $locale: I18NLocaleCode) {
            deleteRecipe(documentId: $documentId, locale: $locale) {
              documentId
            }
          }
        `,
        variables,
      });
    };

    const getLocales = async (documentId: Data.DocumentID) => {
      const entries = await queryDb<Array<{ locale: string }>>(ctx.server, RECIPE_UID, 'findMany', {
        where: { documentId },
      });

      // Each locale has a draft and a published entry
      return [...new Set(entries.map(({ locale }) => locale))].sort();
    };

    test('Deletes only the given locale', async () => {
      const documentId = await createRecipeInEnglishAndFrench('Delete given locale');

      const response = await deleteRecipe({ documentId, locale: 'fr' });

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ data: { deleteRecipe: { documentId } } });
      expect(await getLocales(documentId)).toEqual(['en']);
    });

    test('Deletes nothing when the document is not in the given locale', async () => {
      const { documentId } = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        RECIPE_UID,
        'create',
        {
          locale: 'en',
          data: { name: 'Delete missing locale en' },
        }
      );

      const response = await deleteRecipe({ documentId, locale: 'fr' });

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ data: { deleteRecipe: { documentId } } });
      expect(await getLocales(documentId)).toEqual(['en']);
    });

    test('Deletes only the default locale when no locale is given', async () => {
      const documentId = await createRecipeInEnglishAndFrench('Delete default locale');

      const response = await deleteRecipe({ documentId });

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ data: { deleteRecipe: { documentId } } });
      expect(await getLocales(documentId)).toEqual(['fr']);
    });

    test('Deletes every locale with the "*" locale', async () => {
      const documentId = await createRecipeInEnglishAndFrench('Delete all locales');

      const response = await deleteRecipe({ documentId, locale: '*' });

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ data: { deleteRecipe: { documentId } } });
      expect(await getLocales(documentId)).toEqual([]);
    });
  });
});
