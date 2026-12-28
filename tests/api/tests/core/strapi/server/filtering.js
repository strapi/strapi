'use strict';

module.exports = {
  actions: {
    sanitizeQuery({ strapi }, { uid, query }) {
      const schema = strapi.getModel(uid);

      return strapi.contentAPI.sanitize.query(query, schema, {});
    },
  },
};
