'use strict';

/**
 * The root `labels` query waits for the test once it has resolved, so the test can disconnect
 * before the relations of the labels are loaded. Its steps are named deferreds: the test waits for
 * one (`waitFor`) or resolves one (`release`). `reset` starts again from new deferreds.
 *
 * The spies record the calls to `strapi.contentAPI.validate.query` (the content type each call
 * validates) and to `strapi.log.error`, which they don't let through.
 */

const WAIT_TIMEOUT = 10_000;

const createDeferred = () => {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
};

const createState = () => ({
  rootResolved: createDeferred(),
  disconnected: createDeferred(),
  releaseRoot: createDeferred(),
  operationSettled: createDeferred(),
});

let state = createState();

const deferred = (name) => {
  if (!state[name]?.promise) {
    throw new Error(`Unknown step "${name}"`);
  }
  return state[name];
};

let validateQuery = null;
let logError = null;

const serializeLogged = (value, serializeError) =>
  value instanceof Error ? serializeError(value) : String(value);

const hasRootField = (document, predicate) =>
  document.definitions.some(
    (def) =>
      def.kind === 'OperationDefinition' &&
      def.selectionSet.selections.some((sel) => sel.kind === 'Field' && predicate(sel.name.value))
  );

const waitForAbort = (signal, onAbort) => {
  if (signal.aborted) {
    onAbort(true);
  } else {
    signal.addEventListener('abort', () => onAbort(signal.aborted), { once: true });
  }
};

module.exports = {
  register({ strapi }) {
    strapi.config.set('plugin::graphql.providerOptions.plugins', [
      {
        onExecute({ args }) {
          if (!hasRootField(args.document, (name) => name === 'labels')) {
            return undefined;
          }

          return {
            onExecuteDone() {
              state.operationSettled.resolve();
            },
          };
        },
      },
    ]);
    strapi
      .plugin('graphql')
      .service('extension')
      .use({
        resolversConfig: {
          'Query.labels': {
            middlewares: [
              async (resolve, parent, args, context, info) => {
                const result = await resolve(parent, args, context, info);
                waitForAbort(context.signal, (aborted) => {
                  state.disconnected.resolve(aborted);
                });
                state.rootResolved.resolve();
                await state.releaseRoot.promise;
                return result;
              },
            ],
          },
        },
      });
  },

  actions: {
    reset() {
      state = createState();
    },

    /** Resolves with the value the step was resolved with. */
    async waitFor(_, { name }) {
      let timer;
      try {
        return await Promise.race([
          deferred(name).promise,
          new Promise((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timed out waiting for ${name}`)),
              WAIT_TIMEOUT
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },

    release(_, { name }) {
      deferred(name).resolve();
    },

    spyValidateQuery({ strapi }) {
      const { validate } = strapi.contentAPI;
      const original = validate.query;
      const calls = [];
      validate.query = (...args) => {
        calls.push(args[1]?.uid ?? null);
        return original.apply(validate, args);
      };
      validateQuery = {
        calls,
        restore() {
          validate.query = original;
        },
      };
    },

    clearValidateQueryCalls() {
      validateQuery.calls.length = 0;
    },

    validateQueryCalls() {
      return validateQuery.calls;
    },

    restoreValidateQuery() {
      validateQuery?.restore();
      validateQuery = null;
    },

    spyLogError({ strapi }) {
      const original = strapi.log.error;
      const calls = [];
      strapi.log.error = (...args) => {
        calls.push(args);
      };
      logError = {
        calls,
        restore() {
          strapi.log.error = original;
        },
      };
    },

    logErrorCalls({ serializeError }) {
      return logError.calls.map((args) => args.map((arg) => serializeLogged(arg, serializeError)));
    },

    restoreLogError() {
      logError?.restore();
      logError = null;
    },
  },
};
