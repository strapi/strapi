import type { ContentTypeDefinition } from '@strapi/tests-shared';

export const relation: ContentTypeDefinition = {
  displayName: 'Relation',
  singularName: 'relation',
  pluralName: 'relations',
  kind: 'collectionType',

  attributes: {
    name: {
      type: 'string',
      private: false,
    },
    name_private: {
      type: 'string',
      private: true,
    },
    password: {
      type: 'password',
    },
    // The other side of both relations of document, `relations` and `private_relations`: it
    // points back to the last one.
    documents: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::document.document',
      mappedBy: 'private_relations',
    },
  },
};
