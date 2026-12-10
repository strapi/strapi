import type {} from '@strapi/admin/strapi-server';
import type {} from '@strapi/content-manager/strapi-server';
import type {} from '@strapi/i18n/strapi-server';
// Generated `plugins.d.ts` loads the declarations of the JavaScript users-permissions plugin.
import type {} from '@strapi/plugin-users-permissions/strapi-server';
import type { Core } from '@strapi/strapi';

// With strict types, a type argument is only for names without a registered contract: on a
// registered name, the result is `Core.TypeArgumentOnRegisteredName<name>`, which fails where it is
// used. TypeScript does not infer the name when a type argument is given, so the error is on the
// first use of the result, not on the call.

declare const app: Core.Strapi;
type Other = { other(): string };
type OtherController = { other: Core.ControllerHandler };

// A registered name with a type argument fails, through the root and the plugin lookups.
const rootService = app.service<Other>('plugin::i18n.locales');
rootService satisfies Core.TypeArgumentOnRegisteredName<'plugin::i18n.locales'>;
// @ts-expect-error `plugin::i18n.locales` has a registered contract: remove the type argument.
rootService.other();
// @ts-expect-error The result is not the type argument.
rootService satisfies Other;
const pluginService = app.plugin('i18n').service<Other>('locales');
pluginService satisfies Core.TypeArgumentOnRegisteredName<'plugin::i18n.locales'>;
// @ts-expect-error `plugin::i18n.locales` has a registered contract: remove the type argument.
pluginService.other();
// @ts-expect-error The registered contract is not returned either.
pluginService.getDefaultLocale();
// @ts-expect-error `plugin::i18n.locales` has a registered contract: remove the type argument.
app.controller<OtherController>('plugin::i18n.locales').other;
// @ts-expect-error `plugin::i18n.locales` has a registered contract: remove the type argument.
app.plugin('i18n').controller<OtherController>('locales').other;
// @ts-expect-error `admin::hasPermissions` has a registered contract: remove the type argument.
app.policy<Core.PolicyHandler>('admin::hasPermissions') satisfies Core.PolicyHandler;
app
  .plugin('content-manager')
  .policy<Core.PolicyHandler>('hasPermissions')
  // @ts-expect-error `plugin::content-manager.hasPermissions` has a registered contract: remove the type argument.
  .call(undefined);
// @ts-expect-error `strapi::body` has a registered contract: remove the type argument.
app.middleware<Core.MiddlewareFactory>('strapi::body') satisfies Core.MiddlewareFactory;
app
  .plugin('users-permissions')
  .middleware<Core.MiddlewareFactory>('rateLimit')
  // @ts-expect-error `plugin::users-permissions.rateLimit` has a registered contract: remove the type argument.
  .call(undefined);

// Without a type argument, a registered name resolves to its contract.
app.service('plugin::i18n.locales').getDefaultLocale() satisfies Promise<string | null>;
app.plugin('i18n').service('locales').getDefaultLocale() satisfies Promise<string | null>;
app.plugin('i18n').controller('locales').listLocales satisfies Core.ControllerHandler;

// A name without a registered contract keeps the type argument, and is `unknown` without one.
app.service<Other>('plugin::i18n.unregistered').other() satisfies string;
app.plugin('i18n').service<Other>('unregistered').other() satisfies string;
app.controller<OtherController>('api::unregistered.unregistered').other;
app.policy<Core.PolicyHandler>('global::unregistered') satisfies Core.PolicyHandler;
app.middleware<Core.MiddlewareFactory>('global::unregistered') satisfies Core.MiddlewareFactory;
const unregistered = app.service('plugin::i18n.unregistered');
// @ts-expect-error Without a type argument, a name without a contract is `unknown`.
unregistered.other();
declare const dynamicUid: `plugin::${string}.${string}`;
app.service<Other>(dynamicUid).other() satisfies string;

// Users-permissions is JavaScript and registers no service or controller contracts: its lookups keep
// the type argument.
app.plugin('users-permissions').service<Other>('jwt').other() satisfies string;
app.service<Other>('plugin::users-permissions.jwt').other() satisfies string;
app.plugin('users-permissions').controller<OtherController>('auth').other;
app.controller<OtherController>('plugin::users-permissions.auth').other;
