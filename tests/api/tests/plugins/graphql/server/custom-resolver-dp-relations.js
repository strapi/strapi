'use strict';

module.exports = {
  register({ strapi }) {
    strapi
      .plugin('graphql')
      .service('extension')
      .use({
        typeDefs: /* GraphQL */ `
          type ArticleResponse {
            data: [Article]
          }
          type Query {
            articleByDocumentId(documentId: ID!): Article
            allArticles: ArticleResponse
          }
        `,
        resolvers: {
          Query: {
            async articleByDocumentId(_parent, args) {
              return strapi
                .documents('api::article.article')
                .findFirst({ filters: { documentId: args.documentId } });
            },
            async allArticles() {
              const articleData = await strapi
                .documents('api::article.article')
                .findMany({ populate: { author: true, category: true } });
              return { data: articleData };
            },
          },
        },
      });
  },
};
