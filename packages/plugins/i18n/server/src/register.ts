import _ from 'lodash';
import type { Core, Modules } from '@strapi/types';

import validateLocaleCreation from './controllers/validate-locale-creation';
import graphqlProvider from './graphql';
import { getService } from './utils';
import { aiLocalizationJob } from './models/ai-localization-job';
import { createLocalizationProvider } from './localization';

export default async ({ strapi }: { strapi: Core.Strapi }) => {
  strapi.localization.register(createLocalizationProvider(strapi));
  strapi.get('models').add(aiLocalizationJob);

  extendContentTypes(strapi);
  addContentManagerLocaleMiddleware(strapi);

  strapi
    .hook('strapi::content-types.afterSync')
    .register(({ oldContentTypes, contentTypes }: any) =>
      getService('permissions').actions.repairPermissionsForNewlyLocalizedTypes({
        oldContentTypes,
        contentTypes,
      })
    );
};

// TODO: v5 if implemented in the CM => delete this middleware
/**
 * Adds middleware on CM creation routes to use i18n locale passed in a specific param
 * @param {Strapi} strapi
 */
const addContentManagerLocaleMiddleware = (strapi: Core.Strapi) => {
  strapi.server.router.use(
    '/content-manager/collection-types/:model',
    (ctx: Modules.Http.HttpContext, next: Modules.Http.HttpNext) => {
      if (ctx.method === 'POST' || ctx.method === 'PUT') {
        return validateLocaleCreation(ctx, next);
      }

      return next();
    }
  );

  strapi.server.router.use(
    '/content-manager/single-types/:model',
    (ctx: Modules.Http.HttpContext, next: Modules.Http.HttpNext) => {
      if (ctx.method === 'POST' || ctx.method === 'PUT') {
        return validateLocaleCreation(ctx, next);
      }

      return next();
    }
  );
};

/**
 * Adds locale and localization fields to all content types
 * Even if content type is not localized, it will have these fields
 * @param {Strapi} strapi
 */
const extendContentTypes = (strapi: Core.Strapi) => {
  const { isLocalizedContentType } = getService('content-types');

  Object.values(strapi.contentTypes).forEach((contentType) => {
    const { attributes } = contentType;

    const isLocalized = isLocalizedContentType(contentType);

    _.set(attributes, 'locale', {
      writable: true,
      private: !isLocalized,
      configurable: false,
      visible: false,
      type: 'string',
    });

    _.set(attributes, 'localizations', {
      type: 'relation',
      relation: 'oneToMany',
      target: contentType.uid,
      writable: false,
      private: !isLocalized,
      configurable: false,
      visible: false,
      unstable_virtual: true,
      joinColumn: {
        name: 'document_id',
        referencedColumn: 'document_id',
        referencedTable: strapi.db.metadata.identifiers.getTableName(contentType.collectionName!),
        // ensure the population will not include the results we already loaded
        on({ results }: { results: any[] }) {
          return {
            id: {
              $notIn: results.map((r) => r.id),
            },
          };
        },
      },
    });
  });

  if (strapi.plugin('graphql')) {
    graphqlProvider({ strapi }).register();
  }
};
