'use strict';

/**
 * Test-only plugin for the /tests-next apps. It replaces the `auth: false` routes of the old
 * app template (`tests/app-template/src/api/config`).
 *
 * - It only loads when `STRAPI_TEST_PLUGIN=true` (see `testPluginConfigEntry` in
 *   tests-next/shared/src/test-plugin.ts), and refuses to load otherwise.
 * - Every route answers only to loopback requests (`plugin::tests.loopback` policy).
 *
 * Routes, under /api/tests:
 * - POST /rate-limit { enabled }  turn the login rate limits on or off: admin, and Users &
 *                                  Permissions (`auth/local`, register, password routes)
 * - POST /transfer-token          make sure the test transfer token exists (CLI transfer tests)
 * - GET  /features                feature flags and license features, to gate tests on them
 * - GET  /config?path=a.b         a config value, to check what the config scaffolders wrote
 * - GET  /ai/calls, DELETE /ai/calls   what the fake AI translations provider received
 * - GET  /boot                    an id of the running worker, to tell whether Strapi restarted
 * - POST /db/probe                write the probe row if missing: `created: true` means the
 *                                  database didn't have it, so a reset happened
 * - POST /db/snapshot             SQLite snapshot of the live DB (lib/sqlite-snapshot.js)
 * - POST /db/restore              restore it, without a restart
 * - POST /seed <SeedPlan>         run the seeders in the running server (lib/seed.js)
 * - POST /db/query { uid, method, params }    strapi.db.query(uid)[method](params) (lib/data.js)
 * - POST /documents { uid, method, params }   strapi.documents(uid)[method](params)
 * - POST /scripts/run { script, action, args } an action of a server script (lib/scripts.js)
 * - POST /content-releases/run-scheduled { releaseId }  run now the job the scheduler armed for a
 *                                  release, as its cron would (lib/scheduled-release.js)
 *
 * The server scripts of the app (`test-scripts/*.js`, see lib/scripts.js) are loaded in
 * `register`, and their own `register` and `bootstrap` run in the plugin's.
 *
 * With `STRAPI_TEST_AI_PROVIDER=fake`, registers a fake AI translations provider. Strapi only
 * accepts a custom provider in EE with the `cms-byok-ai` license feature, and otherwise
 * disables every AI feature, so it is opt-in.
 */

const constants = require('./constants.json');
const { isLoopbackAddress } = require('./lib/loopback');
const { createFakeAiTranslationsProvider } = require('./lib/fake-ai-provider');
const sqliteSnapshot = require('./lib/sqlite-snapshot');
const { runSeed } = require('./lib/seed');
const { runDocuments, runQuery } = require('./lib/data');
const serverScripts = require('./lib/scripts');
const { runScheduledRelease } = require('./lib/scheduled-release');

/** Changes on every worker start, so a restart can be told apart from the previous worker. */
const BOOT_ID = `${process.pid}-${Date.now()}`;

const isEnabled = () => process.env[constants.envVar] === 'true';

const fakeAi = createFakeAiTranslationsProvider();

/** True once Strapi has accepted the fake AI translations provider. */
let fakeAiRegistered = false;

const registerFakeAiProvider = (strapi) => {
  const aiTranslations = strapi.plugin('i18n').service('ai-translations');
  aiTranslations.registerProvider({ provider: fakeAi.provider });

  // registerProvider() returns silently when the license doesn't allow a custom provider,
  // and Strapi then disables every AI feature. Fail the boot rather than run tests on that.
  if (!aiTranslations.hasProvider()) {
    throw new Error(
      `${constants.aiProviderEnvVar}=fake, but Strapi rejected the fake AI translations provider. It needs EE with the "cms-byok-ai" license feature and admin.ai.enabled.`
    );
  }
  fakeAiRegistered = true;
};

/** Both middlewares read their config on every request: no restart needed. */
const setLoginRateLimits = (strapi, enabled) => {
  strapi.config.set('admin.rateLimit.enabled', enabled);
  strapi.config.set('plugin::users-permissions.ratelimit.enabled', enabled);
};

/** The app's server scripts, loaded in `register`. */
let scripts = new Map();

const route = (method, path, handler) => ({
  method,
  path,
  handler: `tests.${handler}`,
  config: { auth: false, policies: ['plugin::tests.loopback'] },
});

/**
 * Answers `{ result }`. An error is a test mistake (unknown uid, bad params) or what the test
 * checks (a validation error): return it whole, with its name, instead of a bare 500.
 */
const answerData = async (ctx, run, { stack = false } = {}) => {
  try {
    // JSON drops an `undefined` value: `null` keeps `result` in the body when a method returns
    // nothing.
    ctx.body = { result: (await run()) ?? null };
  } catch (error) {
    const { stack: errorStack, ...serialized } = serverScripts.serializeError(error);
    ctx.status = 400;
    ctx.body = { error: stack ? { ...serialized, stack: errorStack } : serialized };
  }
};

module.exports = {
  async register({ strapi }) {
    if (!isEnabled()) {
      throw new Error(
        `The tests plugin is loaded but ${constants.envVar} is not "true". It must never run outside the test apps.`
      );
    }

    if (process.env[constants.aiProviderEnvVar] === 'fake') {
      // `register` is too early: a license can get `cms-byok-ai` from the license registry only,
      // and Strapi asks it during bootstrap. This hook runs right after that check, and before
      // the bootstrap of i18n, which registers the Strapi-managed provider if there is no other.
      strapi.hook('strapi::content-types.afterSync').register(() => registerFakeAiProvider(strapi));
    }

    scripts = serverScripts.loadScripts(strapi);
    await serverScripts.runHook(scripts, 'register', strapi);
  },

  async bootstrap({ strapi }) {
    // The old app template turned the rate limits off on every boot; tests turn them back on.
    setLoginRateLimits(strapi, false);
    await serverScripts.runHook(scripts, 'bootstrap', strapi);
  },

  policies: {
    loopback: (policyContext) => isLoopbackAddress(policyContext.request.socket?.remoteAddress),
  },

  routes: {
    'content-api': {
      type: 'content-api',
      routes: [
        route('POST', '/rate-limit', 'setRateLimit'),
        route('POST', '/transfer-token', 'ensureTransferToken'),
        route('GET', '/features', 'features'),
        route('GET', '/config', 'config'),
        route('GET', '/ai/calls', 'aiCalls'),
        route('DELETE', '/ai/calls', 'clearAiCalls'),
        route('GET', '/boot', 'boot'),
        route('POST', '/db/probe', 'probeDb'),
        route('POST', '/db/snapshot', 'snapshotDb'),
        route('POST', '/db/restore', 'restoreDb'),
        route('POST', '/seed', 'seed'),
        route('POST', '/db/query', 'query'),
        route('POST', '/documents', 'documents'),
        route('POST', '/scripts/run', 'runScript'),
        route('POST', '/content-releases/run-scheduled', 'runScheduledRelease'),
      ],
    },
  },

  controllers: {
    tests: ({ strapi }) => ({
      setRateLimit(ctx) {
        const { enabled } = ctx.request.body ?? {};
        if (typeof enabled !== 'boolean') {
          return ctx.badRequest('Expected { "enabled": boolean }');
        }
        setLoginRateLimits(strapi, enabled);
        ctx.body = { enabled };
      },

      async ensureTransferToken(ctx) {
        const { token } = strapi.service('admin::transfer');
        const accessKey = constants.transferTokenAccessKey;

        const exists = await token.exists({ accessKey: token.hash(accessKey) });
        if (!exists) {
          await token.create({
            name: 'TestToken',
            description: 'Transfer token of the test suites',
            lifespan: null,
            permissions: ['push', 'pull'],
            accessKey,
          });
        }
        ctx.body = { created: !exists };
      },

      features(ctx) {
        const config = strapi.features.config ?? {};
        const { future = {}, ...flags } = config;
        ctx.body = {
          future,
          flags,
          ee: {
            isEE: strapi.ee?.isEE === true,
            features: (strapi.ee?.features?.list?.() ?? []).map((feature) => feature.name),
          },
        };
      },

      config(ctx) {
        const { path } = ctx.query;
        if (typeof path !== 'string' || path === '') {
          return ctx.badRequest('Expected ?path=<config path>');
        }
        ctx.body = { value: strapi.config.get(path) ?? null };
      },

      aiCalls(ctx) {
        ctx.body = {
          registered: fakeAiRegistered,
          calls: fakeAi.calls,
        };
      },

      boot(ctx) {
        ctx.body = { bootId: BOOT_ID };
      },

      async probeDb(ctx) {
        // One row in Strapi's core store, a table every app has.
        const probe = { type: 'plugin', name: 'tests', key: 'probe' };
        const exists = (await strapi.store.get(probe)) !== null;
        if (!exists) {
          await strapi.store.set({ ...probe, value: true });
        }
        ctx.body = { created: !exists };
      },

      async snapshotDb(ctx) {
        if (!sqliteSnapshot.isSqlite(strapi)) {
          return ctx.badRequest('Snapshots are SQLite only: reset other databases before boot.');
        }
        const start = process.hrtime.bigint();
        await sqliteSnapshot.snapshot(strapi);
        ctx.body = { ms: Number(process.hrtime.bigint() - start) / 1e6 };
      },

      async restoreDb(ctx) {
        if (!sqliteSnapshot.isSqlite(strapi)) {
          return ctx.badRequest('Snapshots are SQLite only: reset other databases before boot.');
        }
        if (!sqliteSnapshot.hasSnapshot(strapi)) {
          return ctx.badRequest('No snapshot: call POST /api/tests/db/snapshot first.');
        }
        const start = process.hrtime.bigint();
        await sqliteSnapshot.restoreSql(strapi);
        ctx.body = { ms: Number(process.hrtime.bigint() - start) / 1e6 };
      },

      async seed(ctx) {
        try {
          ctx.body = await runSeed(strapi, ctx.request.body ?? {});
        } catch (error) {
          // A seed error is a test setup mistake: return it whole instead of a bare 500.
          ctx.status = 400;
          ctx.body = {
            error: { name: error.name, message: error.message, details: error.details },
          };
        }
      },

      async query(ctx) {
        await answerData(ctx, () => runQuery(strapi, ctx.request.body));
      },

      async documents(ctx) {
        await answerData(ctx, () => runDocuments(strapi, ctx.request.body));
      },

      async runScript(ctx) {
        await answerData(ctx, () => serverScripts.runScript(strapi, scripts, ctx.request.body), {
          stack: true,
        });
      },

      async runScheduledRelease(ctx) {
        await answerData(ctx, () => runScheduledRelease(strapi, ctx.request.body?.releaseId));
      },

      clearAiCalls(ctx) {
        fakeAi.calls.length = 0;
        ctx.status = 204;
      },
    }),
  },
};
