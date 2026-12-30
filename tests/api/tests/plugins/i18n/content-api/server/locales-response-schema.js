'use strict';

module.exports = {
  actions: {
    // The schema that the route declares and that the OpenAPI generator documents
    parseLocalesResponse({ strapi }, { body }) {
      const route = strapi
        .plugin('i18n')
        .routes['content-api'].routes.find((r) => r.method === 'GET' && r.path === '/locales');

      if (route === undefined || route.response === undefined) {
        throw new Error('GET /locales content API route has no response schema');
      }

      const result = route.response.safeParse(body);

      return { success: result.success, issues: result.error?.issues };
    },
  },
};
