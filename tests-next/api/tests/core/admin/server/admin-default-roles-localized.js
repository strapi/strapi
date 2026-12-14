'use strict';

/**
 * Records the warnings Strapi logs from the register phase on, and reads the i18n default locale.
 */
const warnings = [];

module.exports = {
  register({ strapi }) {
    const warn = strapi.log.warn.bind(strapi.log);

    strapi.log.warn = (message, ...rest) => {
      warnings.push(String(message));

      return warn(message, ...rest);
    };
  },
  actions: {
    warnings() {
      return warnings;
    },
    getDefaultLocale({ strapi }) {
      return strapi.plugin('i18n').service('locales').getDefaultLocale();
    },
  },
};
