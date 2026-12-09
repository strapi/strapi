'use strict';

const BLOCK_UID = 'default.block';

const calls = { afterUpdate: [], afterDeleteMany: [] };
const unsubscribers = [];

const toJson = (event) => ({ model: { uid: event.model.uid }, result: { id: event.result?.id } });

const subscribers = {
  afterUpdate: () => ({
    models: [BLOCK_UID],
    afterUpdate(event) {
      calls.afterUpdate.push(toJson(event));
    },
  }),
  afterDeleteMany: () => ({
    afterDeleteMany(event) {
      calls.afterDeleteMany.push(toJson(event));
      if (event.model.uid === BLOCK_UID) {
        throw new Error('a subscriber that was never called for components');
      }
    },
  }),
};

module.exports = {
  actions: {
    subscribe({ strapi }, { name }) {
      calls[name] = [];
      unsubscribers.push(strapi.db.lifecycles.subscribe(subscribers[name]()));
    },

    calls(_, { name }) {
      return calls[name];
    },

    unsubscribeAll() {
      unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
    },
  },
};
