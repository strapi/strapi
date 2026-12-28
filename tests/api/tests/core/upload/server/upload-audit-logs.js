'use strict';

/**
 * The upload settings store, and the `media.update` events of the event hub. The test plugin's
 * routes are content API routes, so audit logs skip what these actions do.
 */

let mediaUpdates = [];
let unsubscribe = null;

// A key set to `undefined` stays in the JSON answer, as `null`.
const keepKeys = (value) =>
  JSON.parse(JSON.stringify(value, (key, item) => (item === undefined ? null : item)));

module.exports = {
  actions: {
    async setUploadSettings({ strapi }, { value }) {
      await strapi.store({ type: 'plugin', name: 'upload', key: 'settings' }).set({ value });
    },

    watchMediaUpdates({ strapi }) {
      unsubscribe?.();
      mediaUpdates = [];
      unsubscribe = strapi.eventHub.on('media.update', (payload) => {
        mediaUpdates.push(keepKeys(payload));
      });
    },

    stopWatchingMediaUpdates() {
      unsubscribe?.();
      unsubscribe = null;
      return mediaUpdates;
    },
  },
};
