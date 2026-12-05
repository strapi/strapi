import type { Core } from '@strapi/types';
import { describe, expect, it, vi } from 'vitest';
import { merge } from 'lodash';
import createExtension from '../extension';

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

    const result = extension.generate({ typeRegistry: {} });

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
    expect(extension.generate({ typeRegistry: {} })).toEqual(result);
  });

  describe('merging many configurations', () => {
    // The fold the extension used before merging once at the end: each step merges everything
    // seen so far into a fresh object. Kept as the oracle the single merge has to match.
    const referenceMerge = (configurations: Array<Record<string, any>>) =>
      configurations.reduce(
        (acc, { resolvers, resolversConfig }) => {
          if (typeof resolvers === 'object') {
            acc.resolvers = merge({}, acc.resolvers, resolvers);
          }
          if (typeof resolversConfig === 'object') {
            acc.resolversConfig = merge({}, resolversConfig, acc.resolversConfig);
          }
          return acc;
        },
        { resolvers: {}, resolversConfig: {} }
      );

    const generate = (configurations: Array<Record<string, any> | (() => Record<string, any>)>) => {
      const extension = createExtension({ strapi: {} as Core.Strapi });
      configurations.forEach((configuration) => extension.use(configuration as any));
      return extension.generate({ typeRegistry: {} });
    };

    it('lets the last registered resolver win and the first registered configuration win', () => {
      const result = generate([
        {
          resolvers: { Query: { a: 'first-a', b: 'first-b' } },
          resolversConfig: { 'Query.a': { auth: 'first' }, 'Query.b': { auth: 'first' } },
        },
        {
          resolvers: { Query: { a: 'second-a' } },
          resolversConfig: { 'Query.a': { auth: 'second', policies: ['second'] } },
        },
        {
          resolvers: { Query: { a: 'third-a', c: 'third-c' } },
          resolversConfig: { 'Query.a': { auth: 'third' }, 'Query.c': { auth: 'third' } },
        },
      ]);

      expect(result.resolvers).toEqual({ Query: { a: 'third-a', b: 'first-b', c: 'third-c' } });
      expect(result.resolversConfig).toEqual({
        'Query.a': { auth: 'first', policies: ['second'] },
        'Query.b': { auth: 'first' },
        'Query.c': { auth: 'third' },
      });
    });

    it('resolves factories and skips configurations without resolvers', () => {
      const result = generate([
        () => ({ resolvers: { Query: { a: 'factory' } } }),
        { typeDefs: 'type A { id: ID }' },
        { resolversConfig: { 'Query.a': { auth: false } } },
        { resolvers: { Query: { a: 'plain' } } },
      ]);

      expect(result.typeDefs).toEqual(['type A { id: ID }']);
      expect(result.resolvers).toEqual({ Query: { a: 'plain' } });
      expect(result.resolversConfig).toEqual({ 'Query.a': { auth: false } });
    });

    it('returns empty resolvers and configuration when nothing is registered', () => {
      const result = generate([]);

      expect(result.resolvers).toEqual({});
      expect(result.resolversConfig).toEqual({});
    });

    it('matches the step by step merge on overlapping configurations', () => {
      const fn = (name: string) => () => name;
      const configurations = Array.from({ length: 200 }, (_value, index) => ({
        resolvers: {
          Query: {
            [`field${index % 7}`]: fn(`query-${index}`),
            [`own${index}`]: fn(`own-${index}`),
          },
          [`Type${index % 5}`]: { [`field${index % 3}`]: fn(`type-${index}`) },
        },
        resolversConfig: {
          [`Query.field${index % 7}`]: {
            auth: index % 2 === 0,
            policies: [`policy-${index}`, ...(index % 3 === 0 ? [`extra-${index}`] : [])],
            middlewares: index % 4 === 0 ? [`middleware-${index}`] : undefined,
          },
          [`Query.own${index}`]: { auth: { scope: [`scope-${index}`] } },
        },
      }));

      const result = generate(configurations);
      const expected = referenceMerge(configurations);

      expect(result.resolvers).toEqual(expected.resolvers);
      expect(result.resolversConfig).toEqual(expected.resolversConfig);
      // Same identity for the functions, not copies
      expect((result.resolvers as any).Query.field0).toBe(
        (configurations[196].resolvers.Query as any).field0
      );
      expect(Object.keys(result.resolversConfig)).toEqual(Object.keys(expected.resolversConfig));
    });

    it('does not mutate the registered configurations', () => {
      const first = { resolversConfig: { 'Query.a': { policies: ['first'] } } };
      const second = { resolversConfig: { 'Query.a': { policies: ['second', 'more'] } } };
      const snapshot = structuredClone([first, second]);

      generate([first, second]);

      expect([first, second]).toEqual(snapshot);
    });
  });
});
