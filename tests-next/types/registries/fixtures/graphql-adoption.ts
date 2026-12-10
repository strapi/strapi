// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';
import type {} from '@strapi/plugin-graphql/strapi-server';

declare const app: Core.Strapi;

const extension = app.plugin('graphql').service('extension');
const registry = app.plugin('graphql').service('type-registry').new();

// Extension factories receive the type registry of the schema being built.
extension.use(({ nexus, typeRegistry }) => {
  const registered = typeRegistry.get('Article');
  // @ts-expect-error A type that is not registered is `undefined`.
  registered.name satisfies string;
  if (registered !== undefined) {
    expectTypeOf(registered.config).branded.toEqualTypeOf<Record<string, unknown>>();
    // @ts-expect-error Registration configs do not expose arbitrary fields as any.
    registered.config.kind.toUpperCase();
  }
  expectTypeOf(
    typeRegistry.where(({ config: { kind } }) => kind === 'types').map(({ name }) => name)
  ).branded.toEqualTypeOf<string[]>();

  return {
    types: [nexus.objectType({ name: 'Custom', definition() {} })],
    resolvers: { Query: { custom: () => 'value' } },
    resolversConfig: {
      'Query.custom': { auth: false },
      'Query.articles': {
        auth: { scope: ['api::article.article.find'] },
        policies: [],
        middlewares: [
          (resolve, parent, args, context, info) => resolve(parent, args, context, info),
        ],
      },
      Query: { articles: { auth: false } },
    },
  };
});

extension.use({
  resolversConfig: {
    // @ts-expect-error `auth` is `false` or a route auth config.
    'Query.custom': { auth: true },
  },
});
extension.use({
  resolversConfig: {
    // @ts-expect-error Scopes are lists of action names.
    'Query.custom': { auth: { scope: 'api::article.article.find' } },
  },
});
// @ts-expect-error Resolvers are a resolver map, not a list.
extension.use({ resolvers: [] });

expectTypeOf(
  registry.register('Custom', {}, { kind: 'types' }).has('Custom')
).branded.toEqualTypeOf<boolean>();
registry.registerMany([['A', {}]], (name) => ({ kind: name }));
// Loose on purpose: the fixture checks the members it reads from the package's type definitions.
expectTypeOf(registry.toObject()).not.toBeAny();
expectTypeOf(registry.toObject()).toExtend<Record<string, { name: string; definition: unknown }>>();

const generated = extension.generate({ typeRegistry: registry });
expectTypeOf(generated.typeDefs).branded.toEqualTypeOf<string[]>();
// Loose on purpose: the fixture checks that the resolvers config is a record, not any.
expectTypeOf(generated.resolversConfig).not.toBeAny();
expectTypeOf(generated.resolversConfig).toExtend<Record<string, unknown>>();
// @ts-expect-error Generation needs the registry of the schema being built.
extension.generate({ typeRegistry: {} });

// The shadow CRUD managers chain: every `disable*` method returns its manager.
const articles = extension.use({}).shadowCRUD('api::article.article');
expectTypeOf(
  articles.disableQueries().disableMutations().disableActions(['create']).isDisabled()
).branded.toEqualTypeOf<boolean>();
expectTypeOf(
  articles.field('title').disableInput().disableFilters().hasInputEnabled()
).branded.toEqualTypeOf<boolean>();
// @ts-expect-error The shadow CRUD manager has no arbitrary members.
articles.disable().missing();
// @ts-expect-error A field manager has no arbitrary members.
articles.field('title').disable().missing();
