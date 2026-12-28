import type { ComponentDefinition } from '@strapi/tests-shared';

export const componentB: ComponentDefinition = {
  uid: 'default.component-b',
  displayName: 'component-b',
  attributes: {
    name: {
      type: 'string',
    },
    name_private: {
      type: 'string',
      private: true,
    },
    password: {
      type: 'password',
    },
  },
};
