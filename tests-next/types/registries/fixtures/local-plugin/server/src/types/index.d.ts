// The local plugin `reviews` declares its contracts in `server/src/types/index.ts`, as a published
// plugin does. Each value is the config: the policy handler's second parameter, the middleware
// factory's first parameter, `undefined` when it takes none.
import type { Schema, Struct } from '@strapi/strapi';

export interface ReviewSchema extends Struct.CollectionTypeSchema {
  collectionName: 'reviews_reviews';
  info: { singularName: 'review'; pluralName: 'reviews'; displayName: 'Review' };
  attributes: {
    rating: Schema.Attribute.Integer;
  };
}

declare global {
  namespace Strapi {
    namespace Registries {
      interface PackageContentTypeSchemas {
        'plugin::reviews.review': ReviewSchema;
      }
      interface PackagePolicies {
        'plugin::reviews.has-header': { header?: string };
        'plugin::reviews.is-moderator': { roles: string[] };
        'plugin::reviews.is-owner': { field: string };
      }
      interface PackageMiddlewares {
        'plugin::reviews.timer': undefined;
        'plugin::reviews.rate-limit': { max: number };
      }
    }
  }
}
