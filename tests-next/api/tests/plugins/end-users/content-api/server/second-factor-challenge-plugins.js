'use strict';

/**
 * Installs the magic link and email OTP plugins, which a project opts into from its plugin config,
 * as a project does. The links and codes they are asked to send are kept for the test to read
 * (nothing leaves the server). Set in `register`: the test plugin registers before end-users, so
 * the value is there when the plugin reads its config.
 */
// The app has the plugin as a dependency, so it resolves there; this workspace does not list it
/* eslint-disable import/no-unresolved, node/no-missing-require */
const { defineAuth } = require('@strapi/plugin-end-users/auth');
const plugins = require('@strapi/plugin-end-users/auth/plugins');
/* eslint-enable import/no-unresolved, node/no-missing-require */

const links = [];
const codes = [];

module.exports = {
  register({ strapi }) {
    strapi.config.set(
      'plugin::end-users.auth',
      defineAuth({
        plugins: [
          plugins.magicLink({
            async sendMagicLink({ email, token }) {
              links.push({ email, token });
            },
          }),
          plugins.emailOTP({
            async sendVerificationOTP({ email, otp, type }) {
              codes.push({ email, otp, type });
            },
          }),
        ],
      })
    );
  },

  actions: {
    links() {
      return links;
    },
    codes() {
      return codes;
    },
  },
};
