import type { ContentTypeDefinition } from '@strapi/tests-shared';

export const document: ContentTypeDefinition = {
  displayName: 'Document',
  singularName: 'document',
  pluralName: 'documents',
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
    name_hidden: {
      type: 'string',
      hidden: true,
    },
    name_non_searchable: {
      type: 'string',
      searchable: false,
    },
    name_non_writable: {
      type: 'string',
      writable: false,
    },
    password: {
      type: 'password',
    },
    misc: {
      type: 'integer',
    },
    relations: {
      type: 'relation',
      relation: 'manyToMany',
      target: 'api::relation.relation',
      inversedBy: 'documents',
    },
    private_relations: {
      type: 'relation',
      private: true,
      relation: 'manyToMany',
      target: 'api::relation.relation',
      inversedBy: 'documents',
    },
    componentA: {
      type: 'component',
      component: 'default.component-a',
      repeatable: false,
    },
    componentRepeat: {
      type: 'component',
      component: 'default.component-a',
      repeatable: true,
    },
    dz: {
      type: 'dynamiczone',
      components: ['default.component-a', 'default.component-b'],
    },
  },
};
