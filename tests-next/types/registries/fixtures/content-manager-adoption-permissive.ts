// @program
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';
import type { Controllers } from '@strapi/content-manager/strapi-server';

declare const app: Core.Strapi;

app.plugin('content-manager').service('uid').checkUIDAvailability({ value: 3 });
app.service('plugin::content-manager.document-manager').missing();
app.service('plugin::content-manager.document-manager').countDraftRelations('anything', 1);
app.plugin('content-manager').service('document-metadata').getMetadata('anything', null);
app.plugin('content-manager').service('document-metadata').getManyAvailableStatus('anything', [{}]);
app.service('plugin::content-manager.populate-builder').custom();
app.service('plugin::content-manager.history').findVersionsPage({ query: {} });
app.plugin('content-manager').service('preview').getPreviewUrl('anything', {});
app.service('plugin::content-manager.permission').canConfigureContentType({ userAbility: {} });
// Without strict types, the result is any, as on develop.
expectTypeOf(
  app.plugin('content-manager').service('permission-checker').create({}).sanitizeOutput(1)
).toBeAny();
app.plugin('content-manager').service('content-types').findContentTypesByKind({ kind: 'nope' });
expectTypeOf(
  app.plugin('content-manager').controller('collection-types').custom
).branded.toEqualTypeOf<Core.ControllerHandler | undefined>();
expectTypeOf(app.controller('plugin::content-manager.homepage').custom).branded.toEqualTypeOf<
  Core.ControllerHandler | undefined
>();
expectTypeOf(
  app.controller('plugin::content-manager.history-version').custom
).branded.toEqualTypeOf<Core.ControllerHandler | undefined>();

({
  type: 'admin',
  routes: [
    {
      method: 'GET',
      path: '/',
      handler: 'init.getInitData',
      config: {
        policies: [{ name: 'hasPermissions', config: { hasAtLeastOne: 'yes' } }, 'custom'],
      },
    },
    { method: 'GET', path: '/preview/script', handler: 'preview.getPreviewScript' },
  ],
}) satisfies Core.RouterInputFor<Controllers.RegisteredControllers, 'plugin::content-manager'>;
({
  type: 'admin',
  routes: [{ method: 'PUT', path: '/', handler: 'history-version.restoreVersion' }],
}) satisfies Core.RouterInputFor<Controllers.RouteControllers, 'plugin::content-manager'>;
