'use strict';

const { z } = require('@strapi/utils');

/** The OpenAPI generator as @strapi/core loads it. */
const openapi = require(
  require.resolve('@strapi/openapi', { paths: [require.resolve('@strapi/core')] })
);

module.exports = {
  register({ strapi }) {
    strapi.contentAPI.addQueryParams({
      search: { schema: z.string().max(200).optional() },
    });
  },

  actions: {
    generate({ strapi }, { type }) {
      return openapi.generate(strapi, { type }).document;
    },
  },
};
