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

export interface FormattedZodError {
  path: string[];
  message: string;
  name: 'ValidationError';
  value: undefined;
}

export interface FormattedZodErrors {
  errors: FormattedZodError[];
  message: string;
}

/**
 * Transforms a ZodError into the same shape as `formatYupErrors`.
 * Keeps only the first error per path to match Yup behavior.
 */
export const formatZodErrors = (zodError: z.ZodError): FormattedZodErrors => {
  const seen = new Set<string>();
  const errors: FormattedZodError[] = [];

  for (const issue of zodError.issues) {
    const key = issue.path.join('.');
    if (!seen.has(key)) {
      seen.add(key);
      errors.push({
        path: issue.path.map(String),
        message: issue.message,
        name: 'ValidationError',
        value: undefined,
      });
    }
  }

  return {
    errors,
    message: zodError.issues[0]?.message ?? 'Validation error',
  };
};

/**
 * Zod schema for Strapi entity IDs.
 * Matches `StrapiIDSchema` from `@strapi/utils/yup`: accepts strings or non-negative integers.
 */
export const strapiID = z.union([z.string(), z.number().int().nonnegative()]);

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
 * Async Zod validator matching the signature of `validateYupSchema`.
 */
export const validateZodSchemaAsync =
  <T extends z.Schema>(schema: T) =>
  async (data: unknown, errorMessage?: string): Promise<z.infer<T>> => {
    try {
      return await schema.parseAsync(data);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const { message, errors } = formatZodErrors(error);
        throw new ValidationError(errorMessage || message, { errors });
      }

      throw error;
    }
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
