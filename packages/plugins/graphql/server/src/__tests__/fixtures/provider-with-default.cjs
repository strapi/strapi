'use strict';

module.exports = {
  default: {
    init: async () => ({
      fetch: async () => new Response(JSON.stringify({ data: null }), { status: 200 }),
      isPlaygroundEnabled: () => false,
    }),
  },
};
