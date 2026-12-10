'use strict';

module.exports = {
  actions: {
    // The webhook url validation reads NODE_ENV on each request. Returns the previous value.
    setNodeEnv(_context, { value }) {
      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = value;
      return previous;
    },
  },
};
