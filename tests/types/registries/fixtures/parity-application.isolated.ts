// Strict-off parity: application code as a strict-off v5 application writes it compiles, with the
// schemas `strapi ts:generate-types` writes for it without `typescript.strictTypes` (without the
// `createdBy` and `updatedBy` relations to the admin users, which this program does not declare).
// Compiled against develop too. Isolated: the generated schemas augment the registries.
import { factories } from '@strapi/strapi';
import type { Core, Modules, Schema, Struct, UID } from '@strapi/strapi';

interface SharedSeo extends Struct.ComponentSchema {
  collectionName: 'components_shared_seos';
  info: {
    displayName: 'seo';
  };
  attributes: {
    metaDescription: Schema.Attribute.Text;
    metaTitle: Schema.Attribute.String & Schema.Attribute.Required;
  };
}

interface ApiArticleArticle extends Struct.CollectionTypeSchema {
  collectionName: 'articles';
  info: {
    displayName: 'Article';
    pluralName: 'articles';
    singularName: 'article';
  };
  options: {
    draftAndPublish: true;
  };
  attributes: {
    author: Schema.Attribute.Relation<'manyToOne', 'api::author.author'>;
    body: Schema.Attribute.Blocks;
    category: Schema.Attribute.Enumeration<['news', 'guide']>;
    cover: Schema.Attribute.Media<'images'>;
    createdAt: Schema.Attribute.DateTime;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::article.article'> &
      Schema.Attribute.Private;
    publishedAt: Schema.Attribute.DateTime;
    seo: Schema.Attribute.Component<'shared.seo', false>;
    slug: Schema.Attribute.UID<'title'>;
    teaser: Schema.Attribute.Text & Schema.Attribute.Required;
    title: Schema.Attribute.String & Schema.Attribute.Required;
    updatedAt: Schema.Attribute.DateTime;
    views: Schema.Attribute.Integer & Schema.Attribute.DefaultTo<0>;
  };
}

interface ApiAuthorAuthor extends Struct.CollectionTypeSchema {
  collectionName: 'authors';
  info: {
    displayName: 'Author';
    pluralName: 'authors';
    singularName: 'author';
  };
  options: {
    draftAndPublish: false;
  };
  attributes: {
    articles: Schema.Attribute.Relation<'oneToMany', 'api::article.article'>;
    createdAt: Schema.Attribute.DateTime;
    email: Schema.Attribute.Email;
    locale: Schema.Attribute.String & Schema.Attribute.Private;
    localizations: Schema.Attribute.Relation<'oneToMany', 'api::author.author'> &
      Schema.Attribute.Private;
    name: Schema.Attribute.String & Schema.Attribute.Required;
    publishedAt: Schema.Attribute.DateTime;
    updatedAt: Schema.Attribute.DateTime;
  };
}

declare module '@strapi/strapi' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  export namespace Public {
    export interface ContentTypeSchemas {
      'api::article.article': ApiArticleArticle;
      'api::author.author': ApiAuthorAuthor;
    }
    export interface ComponentSchemas {
      'shared.seo': SharedSeo;
    }
  }
}

declare const strapi: Core.Strapi;

export const articleService = factories.createCoreService('api::article.article', ({ strapi }) => ({
  async findPopular() {
    return strapi.documents('api::article.article').findMany({
      filters: { views: { $gt: 100 } },
      sort: 'views:desc',
    });
  },
}));

export const articleController = factories.createCoreController(
  'api::article.article',
  ({ strapi }) => ({
    async popular(ctx) {
      ctx.body = await strapi.service('api::article.article').findPopular();
    },
  })
);

export const articleRouter = factories.createCoreRouter('api::article.article', {
  config: {
    find: {
      policies: ['global::is-owner'],
      middlewares: ['global::timer'],
    },
  },
});

export const isOwner: Core.PolicyHandler = (policyContext) => {
  return policyContext.is('json');
};

export const timer: Core.MiddlewareFactory = () => {
  return async (ctx, next) => {
    const start = Date.now();
    await next();
    ctx.set('X-Response-Time', `${Date.now() - start}ms`);
  };
};

// A v5 service whose methods call a custom sibling through `this`. On develop, `this.<sibling>` is
// the service `Generic`, `(...args: any[]) => any`: the misuses below compile, and must keep
// compiling with strict types off.
export const authorService = factories.createCoreService('api::author.author', ({ strapi }) => ({
  double(n: number) {
    return n * 2;
  },
  async listBy(params: { limit?: number } = {}) {
    return strapi.documents('api::author.author').findMany({ limit: params.limit });
  },
  async names() {
    const authors = await strapi.documents('api::author.author').findMany();
    return authors.map((author) => author.name);
  },
  // A wrong argument.
  async wrongArgument() {
    const doubled = this.double('two');
    return typeof doubled;
  },
  // An option the parameter type lacks.
  async extraOption() {
    const authors = await this.listBy({ limit: 5, sort: 'name' });
    return authors.length > 0;
  },
  // A result used as another type.
  async wrongResultType() {
    const names = await this.names();
    const first: number = names[0];
    return first > 0;
  },
  // A member the result does not have.
  async unknownMember() {
    const names = await this.names();
    names.unknownMember();
    return true;
  },
  // The same siblings, in the returned value.
  async returned() {
    return this.double(2) + (await this.names()).length;
  },
}));

export async function registerAction() {
  await strapi.service('admin::permission').actionProvider.register({
    uid: 'read-stats',
    section: 'plugins',
    displayName: 'Read stats',
    pluginName: 'parity',
    category: 'stats',
  });
}

export async function readArticles() {
  const articles = await strapi.documents('api::article.article').findMany({
    fields: ['title', 'views'],
    populate: { author: true },
    filters: { title: { $contains: 'v5' } },
  });

  return articles.map((article) => article.title);
}

export async function uploadFile() {
  return strapi
    .plugin('upload')
    .service('upload')
    .upload({
      data: {},
      files: { filepath: '/tmp/a.png', originalFilename: 'a.png', mimetype: 'image/png', size: 1 },
    });
}

export async function customService() {
  return strapi.service('api::article.article').findPopular();
}

export function readConfig() {
  const port: number = strapi.config.get('server.port');
  const custom = strapi.config.get('plugin::my-plugin.option', 'default');

  return { port, custom };
}

export function pluginServices() {
  return {
    permissionChecker: strapi.plugin('content-manager').service('permission-checker'),
    upload: strapi.plugin('upload').service('upload'),
    actionProvider: strapi.service('admin::permission').actionProvider,
  };
}

// Document filters accept and reject the same values as on develop, for concrete and generic
// content type UIDs.
export const concreteFilters = () => [
  strapi.documents('api::article.article').findMany({
    filters: { title: 'x', author: { name: { $eq: 'y' } }, views: { $gt: 1 } },
  }),
  strapi.documents('api::article.article').findMany({
    // @ts-expect-error A nested relation filter checks its attribute values.
    filters: { author: { articles: { title: 123 } } },
  }),
  strapi.documents('api::article.article').findMany({
    // @ts-expect-error A filter checks its attribute values.
    filters: { title: 123 },
  }),
];

export const genericFilters = <TUID extends UID.ContentType>(
  uid: TUID,
  filters: Modules.Documents.Params.Filters.Any<TUID>
) => [
  strapi.documents(uid).findMany({ filters }),
  strapi.documents(uid).findMany({
    // @ts-expect-error Unknown attributes are rejected for a generic UID.
    filters: { title: 'x', anything: { nested: true } },
  }),
];
