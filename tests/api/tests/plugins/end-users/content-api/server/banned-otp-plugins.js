'use strict';

/**
 * Installs the email OTP and phone number plugins, which a project opts into from its plugin
 * config, as a project does: with `defineAuth()` and the plugins the package exports. The code of
 * the email OTP is fixed, and the codes the phone plugin is asked to send, with the number each is
 * for, are kept for the test to read (nothing leaves the server). Set in `register`: the test
 * plugin registers before end-users, so the value is there when the plugin reads its config.
 */
// The app has the plugin as a dependency, so it resolves there; this workspace does not list it
/* eslint-disable import/no-unresolved, node/no-missing-require */
const { defineAuth } = require('@strapi/plugin-end-users/auth');
const plugins = require('@strapi/plugin-end-users/auth/plugins');
/* eslint-enable import/no-unresolved, node/no-missing-require */

const CODE = '123456';
const phoneCodes = [];

module.exports = {
  register({ strapi }) {
    strapi.config.set(
      'plugin::end-users.auth',
      defineAuth({
        plugins: [
          plugins.emailOTP({ generateOTP: () => CODE }),
          plugins.phoneNumber({
            async sendOTP() {
              // Verifying a number is not what this file is about
            },
            async sendPasswordResetOTP({ phoneNumber, code }) {
              phoneCodes.push({ phoneNumber, code });
            },
          }),
        ],
      })
    );
  },

  actions: {
    phoneCodes() {
      return phoneCodes;
    },
  },
};
