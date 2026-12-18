'use strict';

/** What the validation tests do with `strapi` in the server. */
module.exports = {
  actions: {
    setStrictParams({ strapi }, { value } = {}) {
      strapi.config.set('api.documents.strictParams', value);
    },

    /**
     * `strapi.documents(uid)[method](params)`. The undefined values of an object result come back
     * as null, so the result keeps its keys through JSON (`delete` and `clone` without a
     * `documentId` answer `{ documentId: undefined, entries }`).
     */
    async callDocuments({ strapi }, { uid, method, params }) {
      const result = await strapi.documents(uid)[method](params);

      if (result === null || typeof result !== 'object' || Array.isArray(result)) {
        return result;
      }

      return Object.fromEntries(
        Object.entries(result).map(([key, value]) => [key, value === undefined ? null : value])
      );
    },
  },
};
