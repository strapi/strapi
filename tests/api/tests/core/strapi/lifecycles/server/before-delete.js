'use strict';

const PRODUCT_UID = 'api::product-with-compo.product-with-compo';

const seen = { calls: 0, entity: undefined };

module.exports = {
  actions: {
    subscribe({ strapi }) {
      strapi.db.lifecycles.subscribe({
        models: [PRODUCT_UID],
        async beforeDelete(event) {
          seen.calls += 1;
          seen.entity = await strapi.db.query(PRODUCT_UID).findOne({
            ...event.params,
            populate: {
              compo: true,
            },
          });
        },
      });
    },

    seen() {
      return seen;
    },
  },
};
