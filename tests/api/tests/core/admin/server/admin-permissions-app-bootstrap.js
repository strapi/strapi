'use strict';

/**
 * Registers one admin action in the app `register` and one in the app `bootstrap`, the phase the
 * contributor docs recommend. With `TEST_APP_REGISTERS_REMOVED_ACTION=true` in the server env, the
 * app `bootstrap` also registers a third one, which a start without it no longer registers.
 */
const registerPhaseAction = {
  uid: 'app-register-phase.read',
  displayName: 'Read (registered in app register)',
  section: 'settings',
  category: 'app bootstrap test',
};

const bootstrapPhaseAction = {
  uid: 'app-bootstrap-phase.read',
  displayName: 'Read (registered in app bootstrap)',
  section: 'settings',
  category: 'app bootstrap test',
};

const removedAction = {
  uid: 'app-removed.read',
  displayName: 'Read (removed from the app on the next start)',
  section: 'settings',
  category: 'app bootstrap test',
};

const getActionProvider = (strapi) => strapi.service('admin::permission').actionProvider;

module.exports = {
  register({ strapi }) {
    // Runs the app lifecycles exactly where Strapi runs `src/index` register and bootstrap
    const runUserLifecycles = strapi.runUserLifecycles.bind(strapi);

    strapi.runUserLifecycles = async (lifecycleName) => {
      await runUserLifecycles(lifecycleName);

      if (lifecycleName === 'register') {
        await getActionProvider(strapi).register(registerPhaseAction);
      }

      if (lifecycleName === 'bootstrap') {
        await getActionProvider(strapi).register(bootstrapPhaseAction);

        if (process.env.TEST_APP_REGISTERS_REMOVED_ACTION === 'true') {
          await getActionProvider(strapi).register(removedAction);
        }
      }
    };
  },
};
