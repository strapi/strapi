'use strict';

const customConditions = [
  {
    displayName: 'Has price',
    name: 'has-price',
    plugin: 'test',
    handler: () => ({ price: { $exists: true } }),
  },
  {
    displayName: 'Has no price',
    name: 'has-no-price',
    plugin: 'test',
    handler: () => ({ price: { $exists: false } }),
  },
  {
    displayName: 'Has an item without price',
    name: 'has-item-without-price',
    plugin: 'test',
    handler: () => ({ 'items.price': { $exists: false } }),
  },
];

module.exports = {
  bootstrap({ strapi }) {
    return strapi.service('admin::permission').conditionProvider.registerMany(customConditions);
  },
};
