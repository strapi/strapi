// Strict mode with generated `services.ts` and `controllers.ts`, written by the consumer test
// from `app/src/api`. The application sources check their factories against their contracts.
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const app: Core.Strapi;

// An `any` lookup accepts every member: each lookup below rejects one outside its contract.

// A contract export registers the contract, core service methods included.
const article = app.service('api::article.article');
expectTypeOf(article.findIds()).branded.toEqualTypeOf<Promise<string[]>>();
// Loose on purpose: the generated contract resolves to a function that returns a promise, not any.
expectTypeOf(article.find).not.toBeAny();
expectTypeOf(article.find).toExtend<(...args: never[]) => Promise<unknown>>();
// @ts-expect-error Members outside the contract are not registered.
article.missing();

// A contract re-exported from a shared file.
const stats = app.service('api::article.stats');
expectTypeOf(stats.total()).branded.toEqualTypeOf<Promise<number>>();
expectTypeOf(app.api('article').service('stats')).branded.toEqualTypeOf<typeof stats>();
// @ts-expect-error Members outside the contract are not registered.
stats.missing();

// Without a contract export, the service keeps the type its factory returns.
const legacy = app.service('api::article.legacy');
expectTypeOf(legacy.ping()).branded.toEqualTypeOf<'pong'>();
// @ts-expect-error The inferred service has no other member.
legacy.missing();

// A controller contract.
const statsController = app.controller('api::article.stats');
expectTypeOf(statsController.summary).branded.toEqualTypeOf<
  Core.ControllerHandler<{ total: number }>
>();
// @ts-expect-error Actions outside the contract are not registered.
statsController.missing satisfies unknown;
