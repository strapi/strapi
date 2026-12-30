import { GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';
import type { Core } from '@strapi/types';
import { describe, expect, it, vi } from 'vitest';
import createExtension from '../extension';

const createSchema = (field: string) =>
  new GraphQLSchema({
    query: new GraphQLObjectType({ name: 'Query', fields: { [field]: { type: GraphQLString } } }),
  });

const baseSchema = createSchema('base');

describe('GraphQL extension merging', () => {
  it('preserves resolver and policy precedence without mutating registered configurations', () => {
    const firstResolver = vi.fn();
    const secondResolver = vi.fn();
    const first = {
      resolvers: Object.freeze({ Query: Object.freeze({ article: firstResolver }) }),
      resolversConfig: Object.freeze({
        'Query.article': Object.freeze({ auth: false, policies: Object.freeze(['first']) }),
      }),
    };
    const second = {
      resolvers: Object.freeze({ Query: Object.freeze({ article: secondResolver }) }),
      resolversConfig: Object.freeze({
        'Query.article': Object.freeze({
          auth: true,
          policies: Object.freeze(['second', 'additional']),
          middlewares: Object.freeze(['middleware']),
        }),
      }),
    };
    const extension = createExtension({ strapi: {} as Core.Strapi })
      .use(first)
      .use(second);

    const result = extension.generate({ typeRegistry: {}, baseSchema });

    expect(result.resolvers).toEqual({ Query: { article: secondResolver } });
    expect(result.resolversConfig).toEqual({
      'Query.article': {
        auth: false,
        policies: ['first', 'additional'],
        middlewares: ['middleware'],
      },
    });
    expect(second.resolversConfig['Query.article'].auth).toBe(true);
    expect(second.resolversConfig['Query.article'].policies).toEqual(['second', 'additional']);
    expect(extension.generate({ typeRegistry: {}, baseSchema })).toEqual(result);
  });

  it('collects schemas in registration order and gives factories the base schema', () => {
    const first = createSchema('first');
    const second = createSchema('second');
    const typeRegistry = {};
    const factory = vi.fn(() => ({ schemas: [second] }));

    const extension = createExtension({ strapi: {} as Core.Strapi })
      .use({ schemas: [first] })
      .use(factory);

    const result = extension.generate({ typeRegistry, baseSchema });

    expect(result.schemas).toEqual([first, second]);
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ typeRegistry, baseSchema }));
  });

  it('rejects schemas that are not GraphQL schemas', () => {
    const extension = createExtension({ strapi: {} as Core.Strapi }).use({
      schemas: [{ query: {} } as unknown as GraphQLSchema],
    });

    expect(() => extension.generate({ typeRegistry: {}, baseSchema })).toThrow(
      'to be a GraphQL schema'
    );
  });
});
