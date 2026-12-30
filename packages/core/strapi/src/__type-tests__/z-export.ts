/**
 * Type-level tests for the `z` export of @strapi/strapi, compiled by `yarn test:ts`
 * (tsc -p tsconfig.json) and excluded from the build.
 */
import { z as utilsZ } from '@strapi/utils';

import { factories, z } from '../index';

type Assert<T extends true> = T;
type IsEqual<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

// @strapi/strapi exports the zod of @strapi/utils, so schemas from both imports mix.
true satisfies Assert<IsEqual<typeof z, typeof utilsZ>>;

export const route = factories.createRoute({
  method: 'POST',
  path: '/orders/:id/refunds',
  handler: 'api::order.order.refund',
  request: {
    params: { id: z.coerce.number().int() },
    body: { 'application/json': utilsZ.object({ amount: z.number().positive() }) },
  },
});

export const parse = async (ctx: Parameters<typeof route.parseInput>[0]) => {
  const { params, body } = await route.parseInput(ctx);

  true satisfies Assert<IsEqual<typeof params, { id: number }>>;
  true satisfies Assert<IsEqual<typeof body, { amount: number }>>;
};
