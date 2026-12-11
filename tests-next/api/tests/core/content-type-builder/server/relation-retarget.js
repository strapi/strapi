'use strict';

module.exports = {
  actions: {
    /** `strapi.contentTypes[uid]`, `undefined` when the app did not load it. */
    contentType({ strapi }, { uid }) {
      const contentType = strapi.contentTypes[uid];

      return { value: contentType && { attributes: contentType.attributes } };
    },

    /** The link table of a relation, and its number of rows. */
    async linkTable({ strapi }, { uid, attribute }) {
      const { joinTable } = strapi.db.metadata.get(uid).attributes[attribute];
      const [{ count }] = await strapi.db.connection(joinTable.name).count({ count: '*' });

      return { name: joinTable.name, count: Number(count) };
    },

    hasTable({ strapi }, { name }) {
      return strapi.db.connection.schema.hasTable(name);
    },

    /** Drops the reload requests of this worker to the `strapi develop` process. */
    holdReloads() {
      const send = process.send.bind(process);
      process.send = (message, ...args) => (message === 'reload' ? true : send(message, ...args));
    },

    /** The service of `strapi rename:field`. */
    async renameAttribute({ strapi }, { uid, oldName, newName }) {
      strapi.reload.isWatching = false;

      await strapi
        .plugin('content-type-builder')
        .service('schema')
        .renameAttribute(uid, oldName, newName);
    },
  },
};
