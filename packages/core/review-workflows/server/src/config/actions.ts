import type { Core } from '@strapi/types';

// With strict types, `satisfies` keeps the literals, so the IDs are checked. Without, the list has the
// type it has on develop.
export default {
  reviewWorkflows: [
    {
      uid: 'review-workflows.create',
      displayName: 'Create',
      pluginName: 'admin',
      section: 'settings',
      category: 'review workflows',
      subCategory: 'options',
    },
    {
      uid: 'review-workflows.read',
      displayName: 'Read',
      pluginName: 'admin',
      section: 'settings',
      category: 'review workflows',
      subCategory: 'options',
    },
    {
      uid: 'review-workflows.update',
      displayName: 'Update',
      pluginName: 'admin',
      section: 'settings',
      category: 'review workflows',
      subCategory: 'options',
    },
    {
      uid: 'review-workflows.delete',
      displayName: 'Delete',
      pluginName: 'admin',
      section: 'settings',
      category: 'review workflows',
      subCategory: 'options',
    },
    {
      uid: 'review-workflows.stage.transition',
      displayName: 'Change stage',
      pluginName: 'admin',
      section: 'internal',
    },
  ] satisfies Core.IsStrict extends true
    ? readonly Record<string, '' | (string & NonNullable<unknown>) | readonly unknown[]>[]
    : unknown,
};
