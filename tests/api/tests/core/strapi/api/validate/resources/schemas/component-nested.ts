import type { ComponentDefinition } from '@strapi/tests-shared';

export const componentNested: ComponentDefinition = {
  uid: 'default.component-nested',
  displayName: 'component-nested',
  attributes: {
    name: {
      type: 'string',
    },
  },
};
