// Strict mode with a generated `controllers.ts`, written by the consumer test from `app/src/api`.
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const app: Core.Strapi;

/** `true` only for `unknown`: `any` and every other type give `false`. */
declare function exactlyUnknown<T>(
  value: T
): [unknown] extends [T] ? (0 extends 1 & T ? false : true) : false;
declare function isAny<T>(value: T): 0 extends 1 & T ? true : false;

// A core controller factory registers what it returns: the content-type actions.
const article = app.controller('api::article.article');
expectTypeOf(exactlyUnknown(article)).branded.toEqualTypeOf<false>();
expectTypeOf(isAny(article)).branded.toEqualTypeOf<false>();
expectTypeOf(article.find).branded.toEqualTypeOf<Core.ControllerHandler<unknown>>();
expectTypeOf(article.findOne).branded.toEqualTypeOf<Core.ControllerHandler<unknown>>();
// Loose on purpose: the generated contract takes the request context; the fixture checks the result.
expectTypeOf(article.sanitizeQuery).not.toBeAny();
expectTypeOf(article.sanitizeQuery).toExtend<(ctx: never) => Promise<Record<string, unknown>>>();
const apiArticle = app.api('article').controller('article');
expectTypeOf(apiArticle).branded.toEqualTypeOf<typeof article>();
expectTypeOf(article).branded.toEqualTypeOf<typeof apiArticle>();
// A core controller without config has the content-type actions only.
// @ts-expect-error A scaffolded core controller has no other action.
article.findd satisfies unknown;
type Controllers = { article: typeof article };
({
  routes: [{ method: 'GET', path: '/articles', handler: 'article.find' }],
}) satisfies Core.RouterInputFor<Controllers, 'api::article'>;
({
  // @ts-expect-error A typo'd action of a scaffolded core controller fails at boot.
  routes: [{ method: 'GET', path: '/articles', handler: 'article.findd' }],
}) satisfies Core.RouterInputFor<Controllers, 'api::article'>;

// A plain factory registers its return type, without the legacy index signature.
const report = app.controller('api::article.report');
expectTypeOf(isAny(report)).branded.toEqualTypeOf<false>();
const summary = report.summary();
expectTypeOf(summary).branded.toEqualTypeOf<Promise<{ contentTypes: number; kind: 'summary' }>>();
// @ts-expect-error The registered controller has no arbitrary members.
report.missing satisfies unknown;
expectTypeOf(app.api('article').controller('report')).branded.toEqualTypeOf<typeof report>();

// A module without a default export registers `unknown`, like an unregistered UID.
expectTypeOf(exactlyUnknown(app.controller('api::article.helpers'))).branded.toEqualTypeOf<true>();
expectTypeOf(exactlyUnknown(app.controller('api::missing.missing'))).branded.toEqualTypeOf<true>();
expectTypeOf(
  exactlyUnknown(app.api('article').controller('missing'))
).branded.toEqualTypeOf<true>();
