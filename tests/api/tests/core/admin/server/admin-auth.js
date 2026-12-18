'use strict';

module.exports = {
  actions: {
    /** Make `forgotPassword` of the admin auth service a no-op: no email goes out. */
    stubForgotPassword({ strapi }) {
      strapi.service('admin::auth').forgotPassword = () => {};
      return true;
    },
  },
};
