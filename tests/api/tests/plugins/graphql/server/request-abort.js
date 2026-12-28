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

module.exports = {
  register({ strapi }) {
    strapi.config.set('plugin::graphql.apolloServer.plugins', [
      {
        async requestDidStart({ request }) {
          if (!request.query.includes('slow')) {
            return undefined;
          }

          return {
            async willSendResponse() {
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
              context.koaContext.res.once('close', () => {
                state.queryDisconnected.resolve(context.koaContext.res.writableEnded);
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
              context.koaContext.res.once('close', () => {
                state.mutationDisconnected.resolve(context.koaContext.res.writableEnded);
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
