'use strict';

/**
 * A slow query and a slow mutation that wait for the test, so it can disconnect in the middle of
 * an operation. Their steps are named deferreds: the test waits for one (`waitFor`) or resolves
 * one (`release`). `reset` starts again from new deferreds and counters.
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
  queryStarted: createDeferred(),
  queryDisconnected: createDeferred(),
  releaseQuery: createDeferred(),
  mutationStarted: createDeferred(),
  mutationDisconnected: createDeferred(),
  releaseMutation: createDeferred(),
  operationSettled: createDeferred(),
  nestedFieldCalls: 0,
  laterMutationCalls: 0,
});

let state = createState();

const deferred = (name) => {
  if (!state[name]?.promise) {
    throw new Error(`Unknown step "${name}"`);
  }
  return state[name];
};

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
          if (!hasRootField(args.document, (name) => name.includes('slow'))) {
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
        typeDefs: /* GraphQL */ `
          type AbortResult {
            value: String
          }

          type Query {
            slow: AbortResult
            live: AbortResult
          }

          type Mutation {
            slowMutation: String
            laterMutation: String
          }
        `,
        resolvers: {
          Query: {
            async slow(_parent, _args, context) {
              waitForAbort(context.signal, (aborted) => {
                state.queryDisconnected.resolve(aborted);
              });
              state.queryStarted.resolve();
              await state.releaseQuery.promise;
              return {};
            },
            live() {
              return {};
            },
          },
          AbortResult: {
            value() {
              state.nestedFieldCalls += 1;
              return 'completed';
            },
          },
          Mutation: {
            async slowMutation(_parent, _args, context) {
              waitForAbort(context.signal, (aborted) => {
                state.mutationDisconnected.resolve(aborted);
              });
              state.mutationStarted.resolve();
              await state.releaseMutation.promise;
              return 'first mutation result';
            },
            laterMutation() {
              state.laterMutationCalls += 1;
              return 'completed after disconnect';
            },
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

    counters() {
      return {
        nestedFieldCalls: state.nestedFieldCalls,
        laterMutationCalls: state.laterMutationCalls,
      };
    },
  },
};
