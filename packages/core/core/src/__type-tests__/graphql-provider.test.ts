/**
 * Type-level regression tests for `factories.createGraphQLProvider`, compiled by `yarn test:ts`
 * (tsc -p tsconfig.json) and excluded from the build. Each block must compile; `@ts-expect-error`
 * marks the providers that must keep failing.
 *
 * The contract itself, checked with `satisfies`, is tested in @strapi/types
 * (src/providers/__tests__/graphql.test.ts).
 */
import type { Providers } from '@strapi/types';

import { createGraphQLProvider } from '../factories';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

// An application provider: init options, request, and context are typed by the contract; extra members are kept.
export const appProvider = createGraphQLProvider({
  async init(options: Providers.GraphQL.InitOptions<{ graphiql?: boolean }>) {
    return {
      async fetch(request, context) {
        request satisfies Request;
        context.state satisfies Record<string, unknown>;
        return new Response(JSON.stringify({ data: null }));
      },
      isPlaygroundEnabled: () => Boolean(options.landingPage && options.providerOptions.graphiql),
      getCspDirectives: () => ({
        'script-src': ['https://unpkg.com'],
      }),
      destroy: () => Promise.resolve(),
      endpointName(): string {
        return options.endpoint;
      },
    };
  },
});

true satisfies Assert<
  IsEqual<
    Parameters<typeof appProvider.init>[0],
    Providers.GraphQL.InitOptions<{ graphiql?: boolean }>
  >
>;
true satisfies Assert<
  IsEqual<ReturnType<Awaited<ReturnType<typeof appProvider.init>>['endpointName']>, string>
>;

// Without an annotation, `providerOptions` is `Record<string, unknown>` and generic types are `unknown`.
export const untypedOptionsProvider = createGraphQLProvider({
  init(options) {
    true satisfies Assert<IsEqual<typeof options.providerOptions, Record<string, unknown>>>;
    true satisfies Assert<IsEqual<typeof options.schema, unknown>>;
    true satisfies Assert<IsEqual<typeof options.validationRules, ReadonlyArray<unknown>>>;

    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => false,
    };
  },
});

// Options typed with an interface, or with an inline type.
interface YogaOptions {
  apiKey: string;
  graphiql?: boolean;
}

const interfaceOptionsModule = {
  init(options: Providers.GraphQL.InitOptions<YogaOptions>) {
    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => Boolean(options.providerOptions.graphiql),
      apiKey: () => options.providerOptions.apiKey,
    };
  },
};

export const interfaceOptionsProvider = createGraphQLProvider(interfaceOptionsModule);

true satisfies Assert<
  IsEqual<
    Parameters<typeof interfaceOptionsProvider.init>[0],
    Providers.GraphQL.InitOptions<YogaOptions>
  >
>;

export const interfaceOptionsLiteralProvider = createGraphQLProvider({
  init(options: Providers.GraphQL.InitOptions<YogaOptions>) {
    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => Boolean(options.providerOptions.graphiql),
      apiKey: () => options.providerOptions.apiKey,
    };
  },
});

// A module checked with `satisfies` can also go through the helper.
export const inlineOptionsModule = {
  init(options: Providers.GraphQL.InitOptions<{ graphiql?: boolean }>) {
    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => Boolean(options.providerOptions.graphiql),
      endpoint: () => options.endpoint,
    };
  },
} satisfies Providers.GraphQL.Factory<{ graphiql?: boolean }>;

createGraphQLProvider(inlineOptionsModule)
  .init({
    schema: null,
    endpoint: '/graphql',
    landingPage: true,
    validationRules: [],
    formatError: (err) => err,
    providerOptions: { graphiql: true },
  })
  .endpoint() satisfies string;

// An explicit type argument is the module type, and keeps its members outside the contract.
type CustomGraphQLModule = {
  init(
    options: Providers.GraphQL.InitOptions<{ sandbox?: boolean }>
  ): Providers.GraphQL.Provider & { sandboxMode(): boolean };
};

export const explicitModuleProvider = createGraphQLProvider<CustomGraphQLModule>({
  init: (options) => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => Boolean(options.providerOptions.sandbox),
    sandboxMode: () => Boolean(options.providerOptions.sandbox),
  }),
});

explicitModuleProvider
  .init({
    schema: null,
    endpoint: '/graphql',
    landingPage: false,
    validationRules: [],
    formatError: (err) => err,
    providerOptions: { sandbox: true },
  })
  .sandboxMode() satisfies boolean;

// The module may carry members besides `init`, such as a `name`.
export const namedProvider = createGraphQLProvider({
  name: 'yoga',
  version: 1,
  init: () => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => false,
  }),
});

namedProvider.name satisfies string;

// Narrowed schema / validation rule / error types are preserved.
type FakeSchema = { readonly __brand: 'GraphQLSchema' };
type FakeValidationRule = (ctx: unknown) => unknown;
type FakeError = Error & { extensions?: Record<string, unknown> };

export const narrowedProvider = createGraphQLProvider({
  init(
    options: Providers.GraphQL.InitOptions<YogaOptions, FakeSchema, FakeValidationRule, FakeError>
  ) {
    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => options.landingPage,
      schema: () => options.schema,
    };
  },
});

true satisfies Assert<
  IsEqual<ReturnType<ReturnType<typeof narrowedProvider.init>['schema']>, FakeSchema>
>;

createGraphQLProvider({
  // @ts-expect-error a provider must implement `fetch`.
  init: () => ({ isPlaygroundEnabled: () => false }),
});

createGraphQLProvider({
  // @ts-expect-error a provider must implement `isPlaygroundEnabled`.
  init: () => ({
    async fetch() {
      return new Response();
    },
  }),
});

createGraphQLProvider({
  // @ts-expect-error `fetch` must return `Promise<Response>`.
  init: () => ({ fetch: () => new Response(), isPlaygroundEnabled: () => false }),
});

createGraphQLProvider({
  init: () => ({
    async fetch() {
      return new Response();
    },
    // @ts-expect-error `isPlaygroundEnabled` must return a boolean.
    isPlaygroundEnabled: () => 'yes',
  }),
});

createGraphQLProvider({
  init: () => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => true,
    // @ts-expect-error `getCspDirectives` must return `Record<string, string[]>`.
    getCspDirectives: () => ({ 'script-src': 'https://unpkg.com' }),
  }),
});

createGraphQLProvider({
  // @ts-expect-error `init` receives `InitOptions`, not a primitive.
  init: (options: number) => ({
    async fetch() {
      return new Response(String(options));
    },
    isPlaygroundEnabled: () => false,
  }),
});
