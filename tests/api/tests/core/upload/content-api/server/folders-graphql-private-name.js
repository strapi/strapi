'use strict';

module.exports = {
  // Before the GraphQL plugin builds its schema, in its bootstrap.
  register({ strapi }) {
    strapi.getModel('plugin::upload.folder').attributes.name.private = true;
  },
};
