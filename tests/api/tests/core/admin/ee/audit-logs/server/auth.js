'use strict';

const PROVIDER = 'fake-sso';

/** What the fake SSO provider answers next: `{ profile }`, or `{ error }` with its message. */
let outcome = { profile: null };

/** An SSO strategy that returns whatever the current test set, with no identity provider. */
const strategy = {
  name: PROVIDER,
  authenticate() {
    if ('error' in outcome) {
      this.error(new Error(outcome.error));
    } else {
      this.success(outcome.profile);
    }
  },
};

/** Undoes what the actions replaced in the server, newest first. */
const undos = [];

const replaceMethod = (object, method, implementation) => {
  const original = object[method];
  object[method] = implementation;
  undos.push(() => {
    object[method] = original;
  });
  return original;
};

/**
 * `admin.auth.error` events emitted so far, and those still being handled. Failed logins emit
 * without waiting, and the event hub awaits its subscribers, the audit logs one included: once
 * every emitted event is handled, every row they could write is written.
 */
const authErrors = { emitted: 0, inFlight: 0 };

module.exports = {
  register({ strapi }) {
    const { providers = [] } = strapi.config.get('admin.auth', {});
    strapi.config.set('admin.auth.providers', [
      ...providers,
      { uid: PROVIDER, displayName: 'Fake SSO', createStrategy: () => strategy },
    ]);
    // The admin's register already set passport up: this adds the strategies of the providers.
    strapi.service('admin::passport').init();
  },

  bootstrap({ strapi }) {
    const { eventHub } = strapi;
    const { emit } = eventHub;
    eventHub.emit = async (name, ...args) => {
      const isAuthError = name === 'admin.auth.error';
      if (isAuthError) {
        authErrors.emitted += 1;
        authErrors.inFlight += 1;
      }
      try {
        await emit.call(eventHub, name, ...args);
      } finally {
        if (isAuthError) {
          authErrors.inFlight -= 1;
        }
      }
    };
  },

  actions: {
    authErrors() {
      return authErrors;
    },

    setOutcome(_context, next) {
      outcome = next;
    },

    async createUser({ strapi }, user) {
      const { id, email } = await strapi
        .service('admin::user')
        .create({ registrationToken: null, isActive: true, ...user });
      return { id, email };
    },

    async setSsoSettings({ strapi }, providers) {
      await strapi.store({ type: 'core', name: 'admin' }).set({
        key: 'auth',
        value: { providers: { autoRegister: false, defaultRole: null, ...providers } },
      });
    },

    breakCheckCredentials({ strapi }, message) {
      replaceMethod(strapi.service('admin::auth'), 'checkCredentials', async () => {
        throw new Error(message);
      });
    },

    failNextRefreshToken({ strapi }, message) {
      const sessionManager = Object.getPrototypeOf(strapi.sessionManager('admin'));
      const generateRefreshToken = replaceMethod(sessionManager, 'generateRefreshToken', () => {
        sessionManager.generateRefreshToken = generateRefreshToken;
        return Promise.reject(new Error(message));
      });
    },

    addSlowListener({ strapi }, { event, ms }) {
      undos.push(
        strapi.eventHub.on(event, async () => {
          await new Promise((resolve) => {
            setTimeout(resolve, ms);
          });
        })
      );
    },

    restore() {
      while (undos.length > 0) {
        undos.pop()();
      }
    },
  },
};
