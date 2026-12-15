import { graphql, GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';
import { describe, expect, it, vi } from 'vitest';

import { abortFieldsOnClientDisconnect } from '../abort-disconnected-request';

describe('GraphQL request disconnects (AbortSignal)', () => {
  it('does not resolve remaining fields once context.signal is aborted', async () => {
    const childResolver = vi.fn(() => 'completed after disconnect');
    const controller = new AbortController();

    const schema = abortFieldsOnClientDisconnect(
      new GraphQLSchema({
        query: new GraphQLObjectType({
          name: 'Query',
          fields: {
            slow: {
              type: new GraphQLObjectType({
                name: 'SlowResult',
                fields: {
                  value: {
                    type: GraphQLString,
                    resolve: childResolver,
                  },
                },
              }),
              resolve() {
                controller.abort();
                return {};
              },
            },
          },
        }),
      })
    );

    const result = await graphql({
      schema,
      source: '{ slow { value } }',
      contextValue: { signal: controller.signal },
    });

    expect(childResolver).not.toHaveBeenCalled();
    expect(result.errors?.[0]?.extensions?.code).toBe('CLIENT_DISCONNECTED');
  });

  it('resolves fields normally when context.signal is not aborted', async () => {
    const childResolver = vi.fn(() => 'still-live');
    const controller = new AbortController();

    const schema = abortFieldsOnClientDisconnect(
      new GraphQLSchema({
        query: new GraphQLObjectType({
          name: 'Query',
          fields: {
            live: {
              type: new GraphQLObjectType({
                name: 'LiveResult',
                fields: {
                  value: {
                    type: GraphQLString,
                    resolve: childResolver,
                  },
                },
              }),
              resolve: () => ({}),
            },
          },
        }),
      })
    );

    const result = await graphql({
      schema,
      source: '{ live { value } }',
      contextValue: { signal: controller.signal },
    });

    expect(childResolver).toHaveBeenCalledTimes(1);
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ live: { value: 'still-live' } });
  });
});
