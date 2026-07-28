import type { ComponentDefinition, ContentTypeDefinition } from '@strapi/tests-shared';

/**
 * The schemas of the document-service tests, as the Content-Type Builder of the old suite wrote
 * them: component uids are `<category>.<slug of displayName>`.
 */

const localized = { i18n: { localized: true } };
const notLocalized = { i18n: { localized: false } };

export const article: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'articles',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  draftAndPublish: true,
  pluginOptions: localized,
  attributes: {
    title: { type: 'string', pluginOptions: localized },
    password: { type: 'password', pluginOptions: localized },
    private: { type: 'string', private: true, pluginOptions: localized },
    comp: {
      type: 'component',
      repeatable: false,
      component: 'article.comp',
      pluginOptions: localized,
    },
    // article.compo-unique-top-level contains a nested component with every
    // kind of unique field.
    // These are used to test the validation of component unique fields in every case.
    identifiers: {
      type: 'component',
      repeatable: false,
      component: 'article.compo-unique-top-level',
      pluginOptions: localized,
    },
    repeatableIdentifiers: {
      type: 'component',
      repeatable: true,
      component: 'article.compo-unique-top-level',
      pluginOptions: localized,
    },
    identifiersDz: {
      pluginOptions: localized,
      type: 'dynamiczone',
      components: ['article.compo-unique-all'],
    },
    categories: { type: 'relation', relation: 'manyToMany', target: 'api::category.category' },
    categories_private: {
      private: true,
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::category.category',
    },
    dz: {
      pluginOptions: localized,
      type: 'dynamiczone',
      components: ['article.dz-comp', 'article.dz-other-comp'],
    },
  },
};

export const category: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'categories',
  singularName: 'category',
  pluralName: 'categories',
  displayName: 'Category',
  draftAndPublish: true,
  pluginOptions: localized,
  attributes: {
    name: { type: 'string', unique: true, pluginOptions: localized },
    parentCategory: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::category.category',
      inversedBy: 'subcategories',
    },
    subcategories: {
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::category.category',
      mappedBy: 'parentCategory',
    },
  },
};

export const author: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'authors',
  singularName: 'author',
  pluralName: 'authors',
  displayName: 'Author',
  draftAndPublish: true,
  pluginOptions: notLocalized,
  attributes: {
    name: { type: 'string', pluginOptions: notLocalized },
  },
};

export const mixedContent: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'mixed_contents',
  singularName: 'mixed-content',
  pluralName: 'mixed-contents',
  displayName: 'Mixed Content',
  draftAndPublish: true,
  pluginOptions: localized,
  attributes: {
    localizedText: { type: 'string', pluginOptions: localized },
    sharedText: { type: 'string', pluginOptions: notLocalized },
    sharedMedia: { type: 'media', multiple: false, pluginOptions: notLocalized },
  },
};

export const comp: ComponentDefinition = {
  uid: 'article.comp',
  collectionName: 'components_article_comments',
  displayName: 'Comp',
  attributes: {
    // Required leaf: lets component-replacement assert that an id-less component on update
    // is a create (which must supply `text`) rather than a patch.
    text: { type: 'string', required: true },
    note: { type: 'string' },
  },
};

export const dzComp: ComponentDefinition = {
  uid: 'article.dz-comp',
  collectionName: 'components_article_dz_comps',
  displayName: 'dz_comp',
  attributes: {
    name: { type: 'string' },
    media: { allowedTypes: ['images', 'files', 'videos', 'audios'], type: 'media', multiple: true },
  },
};

export const dzOtherComp: ComponentDefinition = {
  uid: 'article.dz-other-comp',
  collectionName: 'components_article_dz_other_comps',
  displayName: 'dz_other_comp',
  attributes: {
    name: { type: 'string' },
  },
};

const unique = (type: string) => ({ pluginOptions: localized, type, unique: true });

export const compoUniqueAll: ComponentDefinition = {
  uid: 'article.compo-unique-all',
  collectionName: 'components_unique_all',
  displayName: 'compo_unique_all',
  attributes: {
    ComponentTextShort: unique('string'),
    ComponentTextLong: unique('text'),
    ComponentNumberInteger: unique('integer'),
    ComponentNumberBigInteger: unique('biginteger'),
    ComponentNumberDecimal: unique('decimal'),
    ComponentNumberFloat: unique('float'),
    ComponentEmail: unique('email'),
    ComponentDateDate: unique('date'),
    ComponentDateDateTime: unique('datetime'),
    ComponentDateTime: unique('time'),
  },
};

export const compoUniqueTopLevel: ComponentDefinition = {
  uid: 'article.compo-unique-top-level',
  collectionName: 'components_unique_top_level',
  displayName: 'compo_unique_top_level',
  attributes: {
    nestedUnique: {
      type: 'component',
      repeatable: false,
      component: 'article.compo-unique-all',
      pluginOptions: localized,
    },
  },
};

export const mixedContentNestedMediaLeaf: ComponentDefinition = {
  uid: 'mixed-content.mixed-content-nested-media-leaf',
  collectionName: 'components_mixed_content_nested_media_leaves',
  displayName: 'Mixed Content Nested Media Leaf',
  attributes: {
    media: { type: 'media', multiple: false, pluginOptions: notLocalized },
  },
};

export const mixedContentNestedMediaWrapper: ComponentDefinition = {
  uid: 'mixed-content.mixed-content-nested-media-wrapper',
  collectionName: 'components_mixed_content_nested_media_wrappers',
  displayName: 'Mixed Content Nested Media Wrapper',
  attributes: {
    nestedLeaf: {
      type: 'component',
      component: 'mixed-content.mixed-content-nested-media-leaf',
      repeatable: false,
      pluginOptions: notLocalized,
    },
  },
};
