import { get } from 'lodash';
import {
  graphql,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  type GraphQLOutputType,
} from 'graphql';
import type { Core, Struct } from '@strapi/types';
import { describe, expect, it, vi } from 'vitest';

import { services } from '../../index';
import defaultConfig from '../../../config/default-config';

const article = {
  uid: 'api::article.article',
  modelType: 'contentType',
  kind: 'collectionType',
  modelName: 'article',
  globalId: 'Article',
  info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
  options: { draftAndPublish: false },
  attributes: { title: { type: 'string' } },
} as unknown as Struct.ContentTypeSchema;

type ServiceName = keyof typeof services;
// Every service factory is called with the strapi instance, some also read builder context
type ServiceFactory = (context: { strapi: Core.Strapi }) => unknown;

const createStrapi = () => {
  const instances: Partial<Record<ServiceName, unknown>> = {};
  const config = { ...defaultConfig };
  const verify = vi.fn(async () => {});

  const strapi = {
    contentTypes: { [article.uid]: article },
    components: {},
    config: {
      get: (key: string, defaultValue?: unknown) => (key === 'environment' ? 'test' : defaultValue),
    },
    auth: { verify },
    get: (name: string) => (name === 'policies' ? { resolve: () => [] } : undefined),
    getModel: (uid: string) => (uid === article.uid ? article : undefined),
    plugin: (name: string) =>
      name === 'graphql'
        ? {
            service(serviceName: ServiceName) {
              instances[serviceName] ??= (services[serviceName] as ServiceFactory)({ strapi });
              return instances[serviceName];
            },
            config: (path: string, defaultValue?: unknown) => get(config, path, defaultValue),
          }
        : undefined,
  } as unknown as Core.Strapi;

  // @strapi/utils reads the global strapi instance for private attributes
  vi.stubGlobal('strapi', strapi);

  const { service } = strapi.plugin('graphql');

  return {
    verify,
    extension: service('extension') as ReturnType<typeof services.extension>,
    contentAPI: service('content-api') as ReturnType<(typeof services)['content-api']>,
  };
};

describe('extension schemas', () => {
  it('merges a graphql-js schema and applies resolversConfig to its fields', async () => {
    const { verify, extension, contentAPI } = createStrapi();

    const customSchema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          hello: { type: GraphQLString, resolve: () => 'world' },
          secret: { type: GraphQLString, resolve: () => 'hidden' },
        },
      }),
    });

    extension.use({
      schemas: [customSchema],
      resolversConfig: { 'Query.hello': { auth: false } },
    });

    const schema = contentAPI.buildSchema();
    const contextValue = { state: { auth: {} } };

    const result = await graphql({ schema, source: '{ hello secret }', contextValue });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ hello: 'world', secret: 'hidden' });
    // Query fields require auth unless disabled: only `secret` is verified
    expect(verify).toHaveBeenCalledTimes(1);

    // Custom schema fields are not mistaken for shadow CRUD fields
    expect(contentAPI.isBuiltInQueryField('hello')).toBe(false);
    expect(contentAPI.isBuiltInQueryField('articles')).toBe(true);
  });

  it('gives factories the base schema so custom schemas can reference Strapi types', async () => {
    const { extension, contentAPI } = createStrapi();
    const factory = vi.fn(({ baseSchema }: { baseSchema: GraphQLSchema }) => {
      const articleType = baseSchema.getType('Article') as GraphQLOutputType;

      return {
        schemas: [
          new GraphQLSchema({
            query: new GraphQLObjectType({
              name: 'Query',
              fields: {
                featuredArticle: {
                  type: articleType,
                  resolve: () => ({ documentId: 'abc', title: 'Featured' }),
                },
              },
            }),
          }),
        ],
        resolversConfig: { 'Query.featuredArticle': { auth: false } },
      };
    });

    extension.use(factory);

    const schema = contentAPI.buildSchema();

    expect(factory).toHaveBeenCalled();
    for (const [{ baseSchema }] of factory.mock.calls) {
      expect(baseSchema).toBeInstanceOf(GraphQLSchema);
      // The base schema only holds Strapi's own types
      expect(baseSchema.getQueryType()?.getFields()).not.toHaveProperty('featuredArticle');
    }

    // Shadow CRUD fields are kept next to the custom one
    expect(Object.keys(schema.getQueryType()!.getFields())).toEqual(
      expect.arrayContaining(['featuredArticle', 'articles', 'article'])
    );

    const result = await graphql({
      schema,
      source: '{ featuredArticle { documentId title } }',
      contextValue: { state: { auth: {} } },
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ featuredArticle: { documentId: 'abc', title: 'Featured' } });
  });

  it('rejects a value that is not a GraphQL schema', () => {
    const { extension, contentAPI } = createStrapi();

    extension.use({ schemas: [{} as GraphQLSchema] });

    expect(() => contentAPI.buildSchema()).toThrow('Expected {} to be a GraphQL schema.');
  });
});
