import type { ContentTypeDefinition } from '@strapi/tests-shared';

export const article: ContentTypeDefinition = {
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  kind: 'collectionType',
  draftAndPublish: true,
  attributes: {
    title: {
      type: 'string',
    },
  },
};
