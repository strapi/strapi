import type { GraphQLFormattedError, GraphQLSchema, ValidationRule } from 'graphql';
import type { Providers } from '@strapi/types';

export interface StrapiGraphQLContext extends Providers.GraphQL.Context {
  /** Root query args keyed by field alias/path for forwarding to relation resolvers */
  rootQueryArgsByPath?: Map<string | number, Record<string, unknown>>;
}

export type GraphQLProviderInitOptions<TOptions = Record<string, unknown>> =
  Providers.GraphQL.InitOptions<TOptions, GraphQLSchema, ValidationRule, unknown> & {
    validationRules: ValidationRule[];
    formatError: (formattedError: GraphQLFormattedError, error: unknown) => GraphQLFormattedError;
  };

export type GraphQLProviderInstance = Providers.GraphQL.Provider;

export type GraphQLProviderModule<TOptions = Record<string, unknown>> = Providers.GraphQL.Factory<
  TOptions,
  GraphQLSchema,
  ValidationRule,
  unknown,
  GraphQLProviderInstance
>;
