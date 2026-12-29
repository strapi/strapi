import _ from 'lodash';
import type { Core } from '@strapi/types';
import { getGlobalId } from '../domain/content-type';

export default async function loadAdmin(strapi: Core.Strapi) {
  strapi.get('services').add(`admin::`, strapi.admin?.services);
  strapi.get('controllers').add(`admin::`, strapi.admin?.controllers);
  strapi.get('content-types').add(`admin::`, formatContentTypes(strapi.admin?.contentTypes ?? {}));
  strapi.get('policies').add(`admin::`, strapi.admin?.policies);
  strapi.get('middlewares').add(`admin::`, strapi.admin?.middlewares);

  const userAdminConfig = strapi.config.get('admin');
  strapi.get('config').set('admin', _.merge(strapi.admin?.config, userAdminConfig));
}

const formatContentTypes = (contentTypes: Core.AdminModule['contentTypes']) => {
  Object.values(contentTypes).forEach((definition) => {
    // A declared schema has no `uid` yet: `getGlobalId` reads its `info` and `globalId` only.
    const { schema } = definition;

    Object.assign(schema, {
      plugin: 'admin',
      globalId: getGlobalId(schema as Parameters<typeof getGlobalId>[0], 'admin'),
    });
  });

  return contentTypes;
};
