'use strict';

/**
 * The document middleware of the locale normalize test: it records each document service call of
 * the given content types that has a `locale` param, as `{ action, locale }`. JSON has no
 * `undefined`: the `locale` key is absent when the param was `undefined`.
 */

let calls = [];

module.exports = {
  actions: {
    setup({ strapi }, { uids }) {
      strapi.documents.use(async (ctx, next) => {
        if (uids.includes(ctx.uid) && 'locale' in ctx.params) {
          calls.push({ action: ctx.action, locale: ctx.params.locale });
        }
        return next();
      });
    },

    resetCalls() {
      calls = [];
    },

    calls() {
      return calls;
    },
  },
};
