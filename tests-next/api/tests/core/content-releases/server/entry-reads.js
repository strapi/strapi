'use strict';

/**
 * Runs a document service read in the server, as content releases makes it. JSON turns a `Date`
 * into a string, so a `Date` comes back as `{ $date: '<ISO string>' }`: the test still sees
 * whether the read returned a string or a `Date`.
 */
const toWire = (value) => {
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
    async read({ strapi }, { uid, method, params }) {
      return toWire(await strapi.documents(uid)[method](params));
    },
  },
};
