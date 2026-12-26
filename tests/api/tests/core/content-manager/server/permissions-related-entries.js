'use strict';

module.exports = {
  // The custom conditions of the roles of the test, registered at bootstrap
  async bootstrap({ strapi }) {
    const { conditionProvider } = strapi.service('admin::permission');

    await conditionProvider.register({
      displayName: 'Book with the open isbn',
      name: 'open-book',
      plugin: 'test',
      handler: () => ({ isbn: { $eq: 'Open isbn' } }),
    });

    // Conditions on a field of the related book of an article
    await conditionProvider.register({
      displayName: 'Article with the open book',
      name: 'article-with-open-book',
      plugin: 'test',
      handler: () => ({ 'book.isbn': { $eq: 'Open isbn' } }),
    });
    await conditionProvider.register({
      displayName: 'Article without the book isbn',
      name: 'article-without-book-isbn',
      plugin: 'test',
      handler: () => ({ 'book.isbn': { $ne: 'Book isbn' } }),
    });
  },
  actions: {
    /**
     * The filters of the queries the permission checker of an admin user builds for a write
     * action, as the Content Manager uses them.
     */
    async sanitizedWriteQueries({ strapi }, { userId, model, action, filters }) {
      const user = await strapi.service('admin::user').findOne(userId);
      const userAbility = await strapi
        .service('admin::permission')
        .engine.generateUserAbility(user);
      const permissionChecker = strapi
        .plugin('content-manager')
        .service('permission-checker')
        .create({ userAbility, model });

      const query = await permissionChecker.sanitizedQuery[action]({ filters });
      const v4Query = await permissionChecker.sanitizedQuery(
        { filters },
        `plugin::content-manager.explorer.${action}`
      );

      return { filters: query.filters, v4Filters: v4Query.filters };
    },
  },
};
