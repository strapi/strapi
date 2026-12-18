'use strict';

module.exports = {
  actions: {
    /**
     * `typeof` of `strapi.sessionManager`, of `strapi.sessionManager(origin)` when `origin` is
     * given, or of their `member`.
     */
    typeOf({ strapi }, { origin, member } = {}) {
      const target = origin ? strapi.sessionManager(origin) : strapi.sessionManager;
      return member ? typeof target[member] : typeof target;
    },
    /** `strapi.sessionManager(origin)[method](...args)` */
    call({ strapi }, { origin, method, args = [] }) {
      return strapi.sessionManager(origin)[method](...args);
    },
    generateSessionId({ strapi }) {
      return strapi.sessionManager.generateSessionId();
    },
    cleanupThreshold({ strapi }) {
      return strapi.sessionManager.cleanupThreshold;
    },
  },
};
