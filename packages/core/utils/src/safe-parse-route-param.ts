import type * as z from 'zod/v4';

/**
 * Parses an extra route param with its schema: asynchronously when the schema can, so that an
 * asynchronous refinement works, and with `safeParse` for a duck-typed schema that has only that.
 */
export const safeParseRouteParam = async (schema: z.ZodTypeAny, value: unknown) =>
  typeof schema.safeParseAsync === 'function'
    ? schema.safeParseAsync(value)
    : schema.safeParse(value);
