export default {
  // No default provider: the app must install a @strapi/provider-graphql-* package and set `provider`.
  provider: undefined,
  providerOptions: {},
  shadowCRUD: true,
  endpoint: '/graphql',
  subscriptions: false,
  maxLimit: -1,
  v4CompatibilityMode: process.env.STRAPI_GRAPHQL_V4_COMPATIBILITY_MODE ?? false,
};
