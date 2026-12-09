/**
 * Type-level regression tests, compiled by `yarn test:ts` (tsc -p tsconfig.json).
 * Each block mirrors a documented user pattern and must compile; `@ts-expect-error` marks
 * the shapes that must keep failing.
 */
import type { ExtendableContext } from 'koa';
import { policy } from '@strapi/utils';

import type { Core, Struct } from '../..';

interface Book extends Struct.CollectionTypeSchema {
  collectionName: 'books';
  info: { singularName: 'book'; pluralName: 'books'; displayName: 'Book' };
  attributes: Record<string, never>;
}

declare module '../../public/registries' {
  export interface ContentTypeSchemas {
    'api::book.book': Book;
  }
}

// The policy context copies the Koa context's own properties, so `state.auth` is readable
// when the context has a `state` (REST); other callers may omit it.
export const isAuthenticated: Core.PolicyHandler = (policyContext) => {
  return policyContext.state?.auth !== undefined;
};

// The server awaits policy handlers, so async policies are allowed.
export const asyncPolicy: Core.PolicyHandler = async (policyContext) => {
  return policyContext.state?.user !== undefined;
};

// The server treats `undefined` as a pass, so a policy that only throws on failure is allowed.
export const throwingPolicy: Core.PolicyHandler = (policyContext) => {
  if (policyContext.state?.user === undefined) {
    throw new Error('Forbidden');
  }
};

// The router sets `params` on the Koa context before route policies run, so an owner check
// reads the route param without a cast; other callers may omit it. On core content routes
// `:id` is a documentId, so this self check fits routes such as `/users/:id`.
export const isOwner: Core.PolicyHandler = (policyContext) => {
  const id = policyContext.params?.id;
  const userId = policyContext.state?.user?.id;

  return userId !== undefined && typeof id === 'string' && id === String(userId);
};

// A param is a raw router value that may be missing, so it must be checked before string use.
export const uncheckedParam: Core.PolicyHandler = (policyContext) => {
  if (policyContext.params === undefined) {
    return false;
  }

  // @ts-expect-error `params.id` is `string | undefined` until it is checked.
  const id: string = policyContext.params.id;

  return id.length > 0;
};

// @ts-expect-error a policy must return a boolean or nothing, not any other value.
export const invalidPolicy: Core.PolicyHandler = () => 'allowed';

// Custom actions in a core controller factory call the base helpers on `this`.
export const bookController: Core.CoreAPI.Controller.FactoryConfig<'api::book.book'> = {
  async latest(ctx) {
    const sanitizedQuery = await this.sanitizeQuery(ctx);
    const sanitized = await this.sanitizeOutput(sanitizedQuery, ctx);
    return this.transformResponse(sanitized);
  },
};

// A plain Koa `ExtendableContext` (what `PolicyContext` is built from) can be passed to a policy.
declare const koaContext: ExtendableContext;
isAuthenticated({ ...koaContext, type: 'koa', is: () => false }, undefined, {
  strapi: {} as Core.Strapi,
});

// With strict types too, the server awaits policy handlers, so async policies are allowed.
export const asyncStrictPolicy: Core.Policy = async (policyContext) => {
  return policyContext.state?.user !== undefined;
};
export const asyncStrictObjectPolicy: Core.Policy = {
  name: 'async',
  handler: async () => true,
};
// @ts-expect-error an async policy must resolve to a boolean or nothing, not any other value.
export const invalidAsyncPolicy: Core.Policy = async () => 'allowed';

// The server builds the context of a REST policy from the middleware context
// (`packages/core/core/src/services/server/policy.ts`). `createPolicyContext` types the copy as an
// `object`, so the server casts it to a policy context.
declare const middlewareContext: Parameters<Core.MiddlewareHandler>[0];
declare const strapi: Core.Strapi;
isAuthenticated(
  policy.createPolicyContext('koa', middlewareContext) as Core.PolicyContext,
  undefined,
  { strapi }
);
