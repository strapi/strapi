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

    // A folder created outside the transfer: the `afterCreate` calls and whether it got timestamps
    async folderCreateOutsideTransfer({ strapi }, { data }) {
      let calls = 0;
      const unsubscribe = strapi.db.lifecycles.subscribe({
        afterCreate() {
          calls += 1;
        },
      });
      try {
        const folder = await strapi.db.query('plugin::upload.folder').create({ data });
        return { calls, createdAt: folder.createdAt ?? null };
      } finally {
        unsubscribe();
      }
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
