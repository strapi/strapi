'use strict';

const { inspect } = require('node:util');

module.exports = {
  actions: {
    /**
     * Drops the cached groups.json, resolves it again, and returns the resolved structure with
     * the arguments of every `strapi.log.error` call made meanwhile.
     */
    async resolveLoggingErrors({ strapi }) {
      const contentStructure = strapi.get('content-structure');
      const errorCalls = [];
      const originalError = strapi.log.error;

      contentStructure.invalidate();
      strapi.log.error = (...args) => {
        errorCalls.push(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))));
        return originalError.apply(strapi.log, args);
      };

      try {
        return { resolved: await contentStructure.resolve(), errorCalls };
      } finally {
        strapi.log.error = originalError;
      }
    },
  },
};
