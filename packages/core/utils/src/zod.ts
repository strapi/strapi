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

/**
 * `validateZodSchema` for schemas with asynchronous refinements or transforms, which a synchronous
 * parse rejects with a zod error that is not a `ZodError`. Throws the same `ValidationError`.
 */
export const validateZodSchemaAsync =
  <T extends z.Schema>(schema: T) =>
  async (data: unknown, errorMessage?: string): Promise<z.infer<T>> => {
    const result = await schema.safeParseAsync(data);

    if (result.success === false) {
      const { message, errors } = formatZodErrors(result.error);
      const useMessage = errorMessage === undefined || errorMessage === '';
      throw new ValidationError(useMessage ? message : errorMessage, { errors });
    }

    return result.data;
  };

const formatZodErrors = (zodError: z.ZodError) => ({
  errors: zodError.issues.map((issue) => {
    return {
      path: issue.path.map(String),
      message: issue.message,
      name: 'ValidationError',
      value: undefined,
    };
  }),
  message: zodError.issues[0]?.message ?? 'Validation error',
});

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
