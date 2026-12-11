'use strict';

const customConditions = [
  {
    displayName: 'Custom Condition',
    name: 'cheap-article',
    plugin: 'test',
    handler: () => ({
      'category.name': { $eq: 'Cheap' },
    }),
  },
];

module.exports = {
  bootstrap({ strapi }) {
    return strapi.service('admin::permission').conditionProvider.registerMany(customConditions);
  },
};
