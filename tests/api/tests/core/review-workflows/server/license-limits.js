'use strict';

/**
 * Serves the review workflows license feature with the limits a test sets (`setLimits`), in the
 * shape the license uses. `strapi.ee` is frozen, so the instance getter is shadowed in register,
 * before any request. The review workflows validation reads the license on every call.
 */
let limits = null;

module.exports = {
  register({ strapi }) {
    const { ee } = strapi;
    const getFeature = (name) =>
      name === 'review-workflows' && limits ? { name, options: limits } : ee.features.get(name);
    const features = {
      list: ee.features.list,
      get: getFeature,
      isEnabled: (name) => getFeature(name) !== undefined,
    };

    Object.defineProperty(strapi, 'ee', {
      get: () => new Proxy({}, { get: (_, key) => (key === 'features' ? features : ee[key]) }),
    });
  },
  actions: {
    setLimits(_, value) {
      limits = value;
    },
  },
};
