// @program
import type { Core } from '@strapi/strapi';
import type {} from '@strapi/content-type-builder/strapi-server';

declare const app: Core.Strapi;

// Loading the Content-Type Builder contracts does not opt applications into strictness: lookups keep
// develop's permissive service and controller types.
app.plugin('content-type-builder').service('api-handler').backup(1).anything();
app.service('plugin::content-type-builder.builder').missing();
app.plugin('content-type-builder').service('component-categories').editCategory(1).anything();
app.service('plugin::content-type-builder.content-structure').commitFromUpdate([]).anything();
app.plugin('content-type-builder').service('content-types').deleteContentType(1, 2).anything();
app.plugin('content-type-builder').service('components').editComponent(1).anything();
app.service('plugin::content-type-builder.schema').renameAttribute(1).anything();
app
  .plugin('content-type-builder')
  .controller('schema')
  .unknownAction?.({} as never, async () => {});
app.controller('plugin::content-type-builder.builder').unknownAction?.({} as never, async () => {});
