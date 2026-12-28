'use strict';

const { inspect } = require('node:util');

// The arguments of every `strapi.log.warn` call since register, before the admin bootstrap warns
const warnCalls = [];

module.exports = {
  register({ strapi }) {
    const originalWarn = strapi.log.warn;
    strapi.log.warn = (...args) => {
      warnCalls.push(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))));
      return originalWarn.apply(strapi.log, args);
    };
  },

  actions: {
    warnCalls() {
      return warnCalls;
    },
  },
};
