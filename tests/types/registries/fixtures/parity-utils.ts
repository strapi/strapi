// Strict-off parity: helpers of `@strapi/utils` as develop declares them.
// Compiled against develop too.
import { expectTypeOf } from 'expect-type';
import type { sanitizeRoutesMapForSerialization } from '@strapi/utils';

declare const sanitizeRoutes: typeof sanitizeRoutesMapForSerialization;

// `sanitizeRoutesMapForSerialization` returns a map of `unknown`.
expectTypeOf(sanitizeRoutes).toEqualTypeOf<
  (map: Record<string, unknown[]>) => Record<string, unknown>
>();
