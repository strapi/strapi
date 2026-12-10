import type { ContentTypeDefinition } from '@strapi/tests-shared';

/**
 * `form.article` of the old api-tests generators (packages/utils/api-tests/generators.js), as
 * `scaffoldContentType` takes it. The old builder created it through the Content-Type Builder,
 * which also wrote the other side of `author` (`targetAttribute: 'articles'`) on the
 * users-permissions user. A scaffold can't add an attribute to a plugin's content type, so
 * `author` is one-way here: the configuration of the article doesn't read that other side.
 */
export const article: ContentTypeDefinition = {
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  attributes: {
    title: {
      type: 'string',
    },
    date: {
      type: 'date',
    },
    jsonField: {
      type: 'json',
    },
    content: {
      type: 'richtext',
    },
    author: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'plugin::users-permissions.user',
    },
  },
};
