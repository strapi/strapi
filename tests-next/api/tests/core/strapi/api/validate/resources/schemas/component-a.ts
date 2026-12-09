import type { ComponentDefinition } from '@strapi/tests-shared';

export const componentA: ComponentDefinition = {
  uid: 'default.component-a',
  displayName: 'component-a',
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
    nestedComponent: {
      type: 'component',
      component: 'default.component-nested',
      repeatable: false,
    },
  },
};
