'use strict';

module.exports = {
  actions: {
    // How many `afterCreate` lifecycles ran for a folder created outside the transfer
    async folderCreateLifecycleCalls({ strapi }, { data }) {
      let calls = 0;
      const unsubscribe = strapi.db.lifecycles.subscribe({
        afterCreate() {
          calls += 1;
        },
      });
      try {
        await strapi.db.query('plugin::upload.folder').create({ data });
      } finally {
        unsubscribe();
      }
      return calls;
    },

    folderAttribute({ strapi }, { name }) {
      const attribute = strapi.db.metadata.get('plugin::upload.folder').attributes[name];
      if (!attribute) {
        return null;
      }
      return {
        target: attribute.target,
        joinColumn: attribute.joinColumn ? { name: attribute.joinColumn.name } : undefined,
      };
    },
  },
};
