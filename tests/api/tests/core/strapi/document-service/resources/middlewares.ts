import type { ContentTypeDefinition } from '@strapi/tests-shared';

import { ARTICLE_UID, type Resources } from '../utils';

const articleSchema: ContentTypeDefinition = {
  kind: 'collectionType',
  collectionName: 'articles',
  singularName: 'article',
  pluralName: 'articles',
  displayName: 'Article',
  draftAndPublish: true,
  attributes: {
    title: {
      type: 'string',
    },
  },
};

const resources: Resources = {
  contentTypes: [articleSchema],
  components: [],
  locales: [],
  fixtures: [
    {
      model: 'article',
      uid: ARTICLE_UID,
      entries: [
        {
          documentId: 'Article1',
          title: 'Article1-Draft-EN',
          publishedAt: null,
        },
        {
          documentId: 'Article2',
          title: 'Article2-Draft-EN',
          publishedAt: null,
        },
      ],
    },
  ],
};

export default resources;
