/**
 * Type-level tests of the GraphQL provider contract, compiled by `yarn test:ts`
 * (tsc -p tsconfig.json). Each block must compile; `@ts-expect-error` marks the providers that
 * must keep failing.
 *
 * Modules are checked with `satisfies`, the way provider packages check theirs. The application
 * helper, `factories.createGraphQLProvider`, is tested in @strapi/core
 * (src/__type-tests__/graphql-provider.test.ts).
 */
import type { Providers } from '../..';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

// A provider on the object literal: init options, request, and context are typed by the contract.
export const appProvider = {
  async init(options: Providers.GraphQL.InitOptions<{ graphiql?: boolean }>) {
    options.endpoint satisfies string;
    options.landingPage satisfies boolean;
    options.providerOptions satisfies { graphiql?: boolean };

    return {
      async fetch(request, context) {
        request satisfies Request;
        context.state satisfies Record<string, unknown>;
        context.signal satisfies AbortSignal | undefined;
        context.request satisfies Request | undefined;
        return new Response(JSON.stringify({ data: null }));
      },
      isPlaygroundEnabled: () => Boolean(options.landingPage && options.providerOptions.graphiql),
      getCspDirectives: () => ({
        'script-src': ['https://unpkg.com'],
      }),
      destroy: () => Promise.resolve(),
      extraMember(): string {
        return options.endpoint;
      },
    };
  },
} satisfies Providers.GraphQL.Factory<{ graphiql?: boolean }>;

// Without type arguments, `providerOptions` is `Record<string, unknown>` and generic types are `unknown`.
export const untypedOptionsProvider = {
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
} satisfies Providers.GraphQL.Factory;

// Options typed with an interface, or with an inline type.
interface YogaOptions {
  apiKey: string;
  graphiql?: boolean;
  maskedErrors?: boolean;
}

export const interfaceOptionsProvider = {
  init(options: Providers.GraphQL.InitOptions<YogaOptions>) {
    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => Boolean(options.providerOptions.graphiql),
    };
  },
} satisfies Providers.GraphQL.Factory<YogaOptions>;

// The module may carry members besides `init`, such as a `name`.
export const namedProvider = {
  name: 'yoga',
  version: 1,
  init: () => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => false,
  }),
} satisfies Providers.GraphQL.Factory;

// Optional methods (`getCspDirectives`, `destroy`) can be omitted.
export const minimalProvider = {
  init: () => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => false,
  }),
} satisfies Providers.GraphQL.Factory;

// A provider can narrow schema, validation rules, error, and context types bivariantly without
// `@strapi/types` depending on `graphql`.
type FakeSchema = { readonly __brand: 'GraphQLSchema' };
type FakeValidationRule = (ctx: unknown) => unknown;
type FakeGraphQLError = Error & { extensions?: Record<string, unknown> };
type NarrowContext = Providers.GraphQL.Context & { userId?: string };

export const narrowedProvider = {
  init(
    options: Providers.GraphQL.InitOptions<
      YogaOptions,
      FakeSchema,
      FakeValidationRule,
      FakeGraphQLError
    >
  ) {
    const formatted: Providers.GraphQL.FormattedError = options.formatError(
      { message: 'boom', locations: [{ line: 1, column: 2 }], path: ['articles', 0] },
      new Error('boom')
    );
    formatted.message satisfies string;

    return {
      async fetch(request: Request, context: NarrowContext): Promise<Response> {
        return new Response(context.userId ?? request.url);
      },
      isPlaygroundEnabled: () => options.landingPage,
    };
  },
};

narrowedProvider satisfies Providers.GraphQL.Factory<
  YogaOptions,
  FakeSchema,
  FakeValidationRule,
  FakeGraphQLError
>;

// When `TError` stays `unknown`, narrowing `TSchema` and `TValidationRule` is bivariantly
// compatible with `Providers.GraphQL.Factory<YogaOptions>` without passing all type arguments.
export const narrowedSchemaProvider = {
  init(options: Providers.GraphQL.InitOptions<YogaOptions, FakeSchema, FakeValidationRule>) {
    return {
      async fetch(request: Request, context: NarrowContext): Promise<Response> {
        return new Response(context.userId ?? request.url);
      },
      isPlaygroundEnabled: () => options.landingPage,
    };
  },
};

narrowedSchemaProvider satisfies Providers.GraphQL.Factory<YogaOptions>;

// `FormattedError` matches the GraphQL spec shape.
export const sampleFormattedError: Providers.GraphQL.FormattedError = {
  message: 'Syntax Error',
  locations: [{ line: 1, column: 1 }],
  path: ['users', 0, 'email'],
  extensions: { code: 'GRAPHQL_PARSE_FAILED' },
};

// `Context` allows arbitrary extra keys (including symbols).
const customKey = Symbol('custom');
export const sampleContext: Providers.GraphQL.Context = {
  state: { user: { id: 1 } },
  request: new Request('http://localhost/graphql'),
  [customKey]: true,
  extraProp: 'allowed',
};

export const missingFetch = {
  // @ts-expect-error a provider must implement `fetch`.
  init: () => ({ isPlaygroundEnabled: () => false }),
} satisfies Providers.GraphQL.Factory;

export const missingIsPlaygroundEnabled = {
  // @ts-expect-error a provider must implement `isPlaygroundEnabled`.
  init: () => ({
    async fetch() {
      return new Response();
    },
  }),
} satisfies Providers.GraphQL.Factory;

export const nonAsyncFetch = {
  // @ts-expect-error `fetch` must return `Promise<Response>`.
  init: () => ({ fetch: () => new Response(), isPlaygroundEnabled: () => false }),
} satisfies Providers.GraphQL.Factory;

export const stringIsPlaygroundEnabled = {
  init: () => ({
    async fetch() {
      return new Response();
    },
    // @ts-expect-error `isPlaygroundEnabled` must return a boolean.
    isPlaygroundEnabled: () => 'yes',
  }),
} satisfies Providers.GraphQL.Factory;

export const badCspDirectives = {
  init: () => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => true,
    // @ts-expect-error `getCspDirectives` must return `Record<string, string[]>`.
    getCspDirectives: () => ({ 'script-src': 'https://unpkg.com' }),
  }),
} satisfies Providers.GraphQL.Factory;

export const nonAsyncDestroy = {
  init: () => ({
    async fetch() {
      return new Response();
    },
    isPlaygroundEnabled: () => false,
    // @ts-expect-error `destroy` must return `Promise<void>`.
    destroy: () => undefined,
  }),
} satisfies Providers.GraphQL.Factory;

export const interfaceWithoutTypeArgument = {
  // @ts-expect-error without a type argument, `providerOptions` is `Record<string, unknown>`.
  init(options: Providers.GraphQL.InitOptions<YogaOptions>) {
    return {
      async fetch() {
        return new Response();
      },
      isPlaygroundEnabled: () => Boolean(options.providerOptions.graphiql),
    };
  },
} satisfies Providers.GraphQL.Factory;
