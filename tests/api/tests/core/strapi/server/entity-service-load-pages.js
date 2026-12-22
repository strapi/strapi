'use strict';

const ARTICLE_UID = 'api::lp-article.lp-article';

module.exports = {
  actions: {
    loadPages({ strapi }, { entity, field, params, pagination }) {
      return strapi.entityService.loadPages(ARTICLE_UID, entity, field, params, pagination);
    },
  },
};
