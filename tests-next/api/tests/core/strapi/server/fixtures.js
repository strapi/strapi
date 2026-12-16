'use strict';

const path = require('node:path');

/**
 * The fixtures of the old builder (`createFixturesFor` and `sanitizedFixtures` of
 * the old api-tests package): one row per fixture through `strapi.db.query`, its components
 * created first by the Document Service's own helpers. @strapi/core exports none of its files.
 */
const components = require(
  path.join(
    path.dirname(require.resolve('@strapi/core/package.json')),
    'dist/services/document-service/components.js'
  )
);

module.exports = {
  actions: {
    async create({ strapi }, { uid, data }) {
      const componentData = await components.createComponents(uid, data);

      return strapi.db.query(uid).create({
        data: Object.assign(
          components.omitComponentData(strapi.getModel(uid), data),
          componentData
        ),
      });
    },

    sanitize({ strapi }, { uid, entries }) {
      return strapi.contentAPI.sanitize.output(entries, strapi.getModel(uid));
    },
  },
};
