'use strict';

/**
 * What the clone locale test did with the Strapi of its process: a document middleware that
 * records the `locale` param of each `clone` call, and the document service `clone` itself.
 *
 * JSON has no `undefined`: a recorded locale is `{ locale }`, without the key when the param was
 * `undefined`, and `clone` gets the names of the params to set to `undefined` in `undefinedKeys`.
 */

let cloneLocales = [];

module.exports = {
  actions: {
    setup({ strapi }) {
      strapi.documents.use(async (ctx, next) => {
        if (ctx.action === 'clone') {
          cloneLocales.push({ locale: ctx.params.locale });
        }
        return next();
      });
    },

    resetCloneLocales() {
      cloneLocales = [];
    },

    cloneLocales() {
      return cloneLocales;
    },

    clone({ strapi }, { uid, params, undefinedKeys = [] }) {
      const cloneParams = { ...params };
      for (const key of undefinedKeys) {
        cloneParams[key] = undefined;
      }
      return strapi.documents(uid).clone(cloneParams);
    },
  },
};
