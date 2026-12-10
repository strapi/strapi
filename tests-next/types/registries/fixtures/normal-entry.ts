// @program
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const app: Core.Strapi;
declare const enabled: Strapi.Registries.Settings extends { strict: true } ? true : false;

expectTypeOf(enabled).branded.toEqualTypeOf<false>();
app.plugin('i18n').service('locales').anything();
app.plugin('sentry').service('sentry').anything();
