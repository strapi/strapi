import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const app: Core.Strapi;

const sentry = app.plugin('sentry').service('sentry');
const application = sentry.custom();
expectTypeOf(application).branded.toEqualTypeOf<'application'>();
// @ts-expect-error An application contract replaces the default instead of intersecting it.
sentry.sendError(new Error('example'));
const fullService = app.service('plugin::sentry.sentry');
expectTypeOf(fullService).branded.toEqualTypeOf<typeof sentry>();
const globalService = strapi.plugin('sentry').service('sentry');
expectTypeOf(globalService).branded.toEqualTypeOf<typeof sentry>();

const config = app.config.get('plugin::sentry');
expectTypeOf(config.dsn).branded.toEqualTypeOf<string>();
expectTypeOf(config.init.application).branded.toEqualTypeOf<true>();
// @ts-expect-error The original Sentry init options are replaced.
config.init.debug satisfies unknown;
const dsn = app.plugin('sentry').config('dsn');
expectTypeOf(dsn).branded.toEqualTypeOf<string>();
const applicationConfig = app.config.get('plugin::sentry.init.application');
expectTypeOf(applicationConfig).branded.toEqualTypeOf<true>();
// @ts-expect-error Application config still validates defaults.
app.config.get('plugin::sentry.sendMetadata', 'yes');

const controller = app.plugin('i18n').controller('settings');
expectTypeOf(controller.custom).branded.toEqualTypeOf<Core.ControllerHandler<'application'>>();
// @ts-expect-error The default controller action is replaced.
controller.getSettings satisfies unknown;
const fullController = app.controller('plugin::i18n.settings');
expectTypeOf(fullController).branded.toEqualTypeOf<typeof controller>();

({
  policies: ['global::isOwner', { name: 'admin::hasPermissions', config: { application: true } }],
}) satisfies Core.RouteConfigFor;
({
  // @ts-expect-error The default admin permissions config is replaced.
  policies: [{ name: 'admin::hasPermissions', config: { actions: ['read'] } }],
}) satisfies Core.RouteConfigFor;
