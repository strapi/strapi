/**
 * Lightweight article + category schemas for document-service API tests.
 *
 * Avoids the heavyweight shared resources (4 content types, 5 components, 3 extra locales).
 */
import type { ContentTypeDefinition } from '@strapi/tests-shared';

import type { Fixture } from '../../utils/fixtures';
import { ARTICLE_UID, AUTHOR_UID, CATEGORY_UID, type Resources } from '../utils';
import { categoryId } from './fixtures';
import { category as categorySchema, comp as compSchema, dzComp as dzCompSchema } from './schemas';

const authorSchema: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'authors',
  singularName: 'author',
  pluralName: 'authors',
  displayName: 'Author',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: false,
    },
  },
  attributes: {
    name: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: false,
        },
      },
    },
  },
};

const minimalCategorySchema: ContentTypeDefinition = {
  ...categorySchema,
  attributes: {
    name: categorySchema.attributes.name,
  },
};

const articleWithCategoriesSchema: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'articles',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    categories: {
      type: 'relation',
      relation: 'manyToMany',
      target: CATEGORY_UID,
    },
  },
};

const articleWithComponentsSchema: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'articles',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  draftAndPublish: true,
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    comp: {
      type: 'component',
      repeatable: false,
      component: 'article.comp',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    dz: {
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
      type: 'dynamiczone',
      components: ['article.dz-comp'],
    },
  },
};

const articleWithComponentsSchemaWithCategories: ContentTypeDefinition = {
  ...articleWithComponentsSchema,
  attributes: {
    ...articleWithComponentsSchema.attributes,
    categories: {
      type: 'relation',
      relation: 'manyToMany',
      target: CATEGORY_UID,
    },
  },
};

const categoryFixtures = [
  {
    documentId: 'Cat1',
    name: 'Cat1-EN',
    publishedAt: null,
    locale: 'en',
    createdBy: 1,
    updatedBy: 1,
  },
  {
    documentId: 'Cat1',
    name: 'Cat1-NL',
    publishedAt: null,
    locale: 'nl',
    createdBy: 1,
    updatedBy: 1,
  },
  {
    documentId: 'Cat2',
    name: 'Cat2-EN',
    publishedAt: null,
    locale: 'en',
    createdBy: 1,
    updatedBy: 1,
  },
];

const deleteArticleFixtures = (fixtures: Record<string, Fixture[]>) => {
  const category = (name: string) => categoryId(fixtures.category, name);

  return [
    {
      documentId: 'Article1',
      title: 'Article1-Draft-EN',
      publishedAt: null,
      locale: 'en',
      categories: [category('Cat1-EN')],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article2',
      title: 'Article2-Draft-EN',
      publishedAt: null,
      locale: 'en',
      categories: [],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article1',
      title: 'Article1-Draft-NL',
      publishedAt: null,
      locale: 'nl',
      categories: [category('Cat1-NL')],
      createdBy: 1,
      updatedBy: 1,
    },
  ];
};

const findOneArticleFixtures = (fixtures: Record<string, Fixture[]>) => {
  const category = (name: string) => categoryId(fixtures.category, name);

  return [
    {
      documentId: 'Article1',
      title: 'Article1-Draft-EN',
      publishedAt: null,
      locale: 'en',
      categories: [category('Cat1-EN')],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article2',
      title: 'Article2-Published-EN',
      publishedAt: '2019-01-01T00:00:00.000Z',
      locale: 'en',
      categories: [],
      createdBy: 1,
      updatedBy: 1,
    },
  ];
};

const findOneAuthorFixtures = [
  {
    documentId: 'Author1',
    name: 'Author1-Draft',
    publishedAt: null,
    createdBy: 1,
    updatedBy: 1,
  },
];

type MinimalArticleCategoryOptions = {
  withComponents?: boolean;
  withAuthor?: boolean;
  withCategory?: boolean;
  withFixtures?: boolean;
  withFindOneFixtures?: boolean;
};

export const createMinimalArticleCategoryResources = (
  options: MinimalArticleCategoryOptions = {}
): Resources => {
  const {
    withComponents = false,
    withAuthor = false,
    withCategory = true,
    withFixtures = true,
    withFindOneFixtures = false,
  } = options;

  let articleSchema = articleWithCategoriesSchema;
  if (withComponents) {
    articleSchema = withCategory
      ? articleWithComponentsSchemaWithCategories
      : articleWithComponentsSchema;
  }

  const contentTypes: ContentTypeDefinition[] = [];
  const fixtures: Resources['fixtures'] = [];

  if (withCategory) {
    contentTypes.push(minimalCategorySchema);
    fixtures.push({
      model: 'category',
      uid: CATEGORY_UID,
      entries: withFixtures ? categoryFixtures : [],
    });
  }

  contentTypes.push(articleSchema);

  if (withAuthor) {
    contentTypes.push(authorSchema);
  }

  if (withFindOneFixtures) {
    fixtures.push({ model: 'article', uid: ARTICLE_UID, entries: findOneArticleFixtures });
    if (withAuthor) {
      fixtures.push({ model: 'author', uid: AUTHOR_UID, entries: findOneAuthorFixtures });
    }
  } else {
    fixtures.push({
      model: 'article',
      uid: ARTICLE_UID,
      entries: withFixtures && withComponents ? deleteArticleFixtures : [],
    });

    if (withAuthor) {
      fixtures.push({ model: 'author', uid: AUTHOR_UID, entries: [] });
    }
  }

  return {
    locales: [
      { name: 'nl', code: 'nl' },
      { name: 'en', code: 'en' },
    ],
    components: withComponents ? [compSchema, dzCompSchema] : [],
    contentTypes,
    fixtures,
  };
};
