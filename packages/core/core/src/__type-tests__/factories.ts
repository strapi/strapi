/**
 * Type-level regression tests for the real `factories.createCoreController`, compiled by
 * `yarn test:ts` (tsc -p tsconfig.json) and excluded from the build. Each call must compile.
 */
import type { Context } from 'koa';
import { createCoreController, createCoreService } from '../factories';

// Operands wrapped in a tuple: TypeScript's error type (an unresolved type, printed as `any`)
// would otherwise make the comparison true for any other operand.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

// No content type is added to the registry here: a module augmentation would apply to the whole
// package program. The registered-type cases live in @strapi/types
// (src/core/__tests__/policy-controller.test.ts).

// A controller type passed explicitly, without the generic actions of `Extendable`.
type CustomController = { custom(ctx: Context): Promise<unknown> };

// No type arguments: custom actions call the base helpers,
// the core actions and any other action on `this`.
export const inferred = createCoreController('api::book.book', ({ strapi }) => ({
  async latest(ctx: Context) {
    strapi.log.info('latest');
    await this.find(ctx, async () => {});
    await this.other(ctx, async () => {});
    return this.transformResponse(await this.sanitizeOutput(await this.sanitizeQuery(ctx), ctx));
  },
}));

// No type arguments, object config.
export const inferredObject = createCoreController('api::book.book', {
  async latest(ctx: Context) {
    return this.transformResponse(await this.sanitizeQuery(ctx));
  },
});

// No config at all.
export const bare = createCoreController('api::book.book');

// A config that adds no action: no action name beyond the content-type actions.
const emptyFn = createCoreController('api::book.book', () => ({}));
const emptyObject = createCoreController('api::book.book', {});
type HasIndex<T> = string extends keyof T ? true : false;
export type EmptyControllerChecks = [
  Expect<Equal<HasIndex<ReturnType<typeof bare>>, false>>,
  Expect<Equal<HasIndex<ReturnType<typeof emptyFn>>, false>>,
  Expect<Equal<HasIndex<ReturnType<typeof emptyObject>>, false>>,
];

// Explicit type arguments: `this` exposes the core actions, the declared custom actions and
// any other action, as `Extendable` does.
export const explicit = createCoreController<'api::book.book', CustomController>(
  'api::book.book',
  () => ({
    async custom(ctx) {
      await this.find(ctx, async () => {});
      await this.other(ctx, async () => {});
      return this.transformResponse(await this.sanitizeQuery(ctx));
    },
  })
);

// An action that returns a value computed from `this` keeps the factory's inferred actions: `this`
// does not fix the inferred controller to its constraint (CMS-2624). The core action override and
// the object config take the same path.
const returnsThis = createCoreController('api::book.book', ({ strapi }) => ({
  async ping(): Promise<'pong'> {
    return 'pong';
  },
  async latest(ctx) {
    strapi.log.info('latest');
    return this.transformResponse(await this.sanitizeOutput([], ctx));
  },
  async find(ctx) {
    return this.transformResponse(await this.sanitizeQuery(ctx));
  },
}));
const returnsThisObject = createCoreController('api::book.book', {
  async ping(): Promise<'pong'> {
    return 'pong';
  },
  async latest(ctx) {
    return this.transformResponse(await this.sanitizeQuery(ctx));
  },
});
type ReturnsThis = ReturnType<typeof returnsThis>;
type ReturnsThisObject = ReturnType<typeof returnsThisObject>;

// The same for a core service: a method that returns a value computed from `this` keeps the others.
const serviceReturnsThis = createCoreService('api::book.book', {
  async ping(): Promise<'pong'> {
    return 'pong';
  },
  async latest() {
    return this.ping();
  },
});
type ServiceReturnsThis = ReturnType<typeof serviceReturnsThis>;

// With strict types, a custom sibling read through `this` keeps its own type where the method's
// returned value does not read `this`, and is `unknown`, never `any`, in a returned value
// (CMS-2679). Without strict types, it is `any`, as on develop: the strict-off parity fixture checks
// that (tests-next/types/strict-off-parity/app/src/api/author/services/author.ts).
const serviceSiblings = createCoreService('api::book.book', ({ strapi }) => ({
  double(n: number) {
    return n * 2;
  },
  async names() {
    strapi.log.info('names');
    return ['name'];
  },
  async typed() {
    const doubled = this.double(2);
    const names = await this.names();
    const checks: [Expect<Equal<typeof doubled, number>>, Expect<Equal<typeof names, string[]>>] = [
      true,
      true,
    ];
    // Not returned: a returned value computed from `this` would make the siblings `unknown`.
    strapi.log.info(`${doubled} ${names.length} ${checks.length}`);
  },
  async returned() {
    return this.double(2);
  },
}));
type ServiceSiblings = ReturnType<typeof serviceSiblings>;

export type ReturnsThisChecks = [
  Expect<Equal<ReturnType<ReturnsThis['ping']>, Promise<'pong'>>>,
  Expect<Equal<ReturnType<ReturnsThis['latest']>, Promise<unknown>>>,
  Expect<Equal<ReturnType<ReturnsThisObject['ping']>, Promise<'pong'>>>,
  Expect<Equal<ReturnType<ReturnsThisObject['latest']>, Promise<unknown>>>,
  Expect<Equal<ReturnType<ServiceReturnsThis['ping']>, Promise<'pong'>>>,
  // A sibling read through `this` in a returned value is `unknown`, not `any`: its type is not
  // known yet when `this` is resolved. Annotate the method's return type to keep it.
  Expect<Equal<ReturnType<ServiceReturnsThis['latest']>, Promise<unknown>>>,
  Expect<Equal<ReturnType<ServiceSiblings['double']>, number>>,
  Expect<Equal<ReturnType<ServiceSiblings['typed']>, Promise<void>>>,
  Expect<Equal<ReturnType<ServiceSiblings['returned']>, Promise<unknown>>>,
];
