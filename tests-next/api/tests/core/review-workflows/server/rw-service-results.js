'use strict';

/**
 * The review workflows services, called in the server as the old test called them in its own
 * process. JSON turns a `Date` into a string and drops a key whose value is `undefined`, so a
 * `Date` comes back as `{ $date: '<ISO string>' }` and `undefined` as `{ $undefined: true }`: the
 * strict assertions of the test still see both.
 */
const toWire = (value) => {
  if (value === undefined) {
    return { $undefined: true };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map(toWire);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toWire(item)]));
  }
  return value;
};

module.exports = {
  actions: {
    async call({ strapi }, { service, method, args = [] }) {
      const result = await strapi
        .plugin('review-workflows')
        .service(service)
        [method](...args);
      return toWire(result);
    },
  },
};
