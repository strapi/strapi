import * as z from 'zod/v4';

import { ValidationError } from './errors';

/**
 * Re-export of the Zod v4 schema builder from the same version Strapi uses
 * internally. Intended for packages that already depend on `@strapi/utils`.
 *
 * For `contentAPI.addQueryParams` / `addInputParams`, pass a factory instead
 * of importing this `z` (or `zod` / `zod/v4`). Strapi supplies its own Zod:
 *
 * @example
 * strapi.contentAPI.addQueryParams({
 *   search: {
 *     schema: (z) => z.string().max(200).optional(),
 *     matchRoute: (route) => route.path.includes('articles'),
 *   },
 * });
 */
export { z };

export const validateZodSchema =
  <T extends z.Schema>(schema: T) =>
  (data: unknown, errorMessage?: string): z.infer<T> => {
    try {
      return schema.parse(data);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const { message, errors } = formatZodErrors(error);
        throw new ValidationError(errorMessage || message, { errors });
      }

      throw error;
    }
  };

// The issues a `validateZodSchemaAsync` error lists. One issue is about 110 bytes in a response.
const MAX_REPORTED_ISSUES = 100;

const TOO_MANY_ISSUES = 'Too many validation errors';

/**
 * `validateZodSchema` for schemas with asynchronous refinements or transforms, which a synchronous
 * parse rejects with a zod error that is not a `ZodError`. Throws the same `ValidationError`, with
 * two limits for data that has many issues:
 *
 * - `details.errors` lists the first 100 issues, and `details.total` counts them all when there are
 *   more.
 * - When zod overflows the stack while it collects the issues (from about 120,000 issues), the error
 *   has one root issue, "Too many validation errors".
 *
 * Bound arrays in the schema with `.max()`: zod checks the length before it parses the items.
 */
export const validateZodSchemaAsync =
  <T extends z.Schema>(schema: T) =>
  async (data: unknown, errorMessage?: string): Promise<z.infer<T>> => {
    const toError = (message: string, details: Record<string, unknown>) => {
      const useMessage = errorMessage === undefined || errorMessage === '';
      return new ValidationError(useMessage ? message : errorMessage, details);
    };

    let result: z.ZodSafeParseResult<z.infer<T>>;

    try {
      result = await schema.safeParseAsync(data);
    } catch (error) {
      // A refinement that throws a `ZodError`, as `validateZodSchema` converts it.
      if (error instanceof z.ZodError) {
        const { message, details } = formatCappedZodErrors(error);
        throw toError(message, details);
      }

      if (error instanceof RangeError && error.message.includes('call stack')) {
        throw toError(TOO_MANY_ISSUES, {
          errors: [
            { path: [], message: TOO_MANY_ISSUES, name: 'ValidationError', value: undefined },
          ],
        });
      }

      throw error;
    }

    if (result.success === false) {
      const { message, details } = formatCappedZodErrors(result.error);
      throw toError(message, details);
    }

    return result.data;
  };

const formatZodErrors = (zodError: z.ZodError, limit = zodError.issues.length) => ({
  errors: zodError.issues.slice(0, limit).map((issue) => {
    return {
      path: issue.path.map(String),
      message: issue.message,
      name: 'ValidationError',
      value: undefined,
    };
  }),
  message: zodError.issues[0]?.message ?? 'Validation error',
});

/**
 * The details of a `validateZodSchemaAsync` error: the first `MAX_REPORTED_ISSUES` issues, sliced
 * before they are formatted, and their total when there are more.
 */
const formatCappedZodErrors = (zodError: z.ZodError) => {
  const { message, errors } = formatZodErrors(zodError, MAX_REPORTED_ISSUES);
  const total = zodError.issues.length;

  return { message, details: total > MAX_REPORTED_ISSUES ? { errors, total } : { errors } };
};

type FormErrors = Record<string, string>;

/**
 * Converts a ZodError into form-compatible errors matching
 * getYupValidationErrors from @strapi/admin Form component.
 *
 * Returns a flat object with dot-path keys and string error messages.
 * Only the first error per path is kept (matches Yup behavior).
 * Root-level errors (path = []) are stored under the empty string key ''.
 */
export const getZodValidationErrors = (error: z.ZodError): FormErrors => {
  const errors: FormErrors = {};

  for (const issue of error.issues) {
    const path = issue.path.join('.');
    if (!(path in errors)) {
      errors[path] = issue.message;
    }
  }

  return errors;
};
