import * as z from 'zod/v4';

/**
 * Standard query parameter validators that can be reused across different route validators
 *
 * These schemas provide the basic structure validation for common Strapi API query parameters.
 * They can be used as building blocks for both generic validation and schema-aware validation.
 */

/**
 * Fields parameter validation
 * Supports: 'title', ['title', 'name'], or '*'
 */
export const queryFieldsSchema = z
  .union([z.string(), z.array(z.string())])
  .describe('Select specific fields to return in the response');

/**
 * Populate parameter validation
 * Supports: '*', 'relation', ['relation1', 'relation2'], or complex objects
 */
export const queryPopulateSchema = z
  .union([z.literal('*'), z.string(), z.array(z.string()), z.record(z.string(), z.any())])
  .describe('Specify which relations to populate in the response');

/**
 * Sort parameter validation
 * Supports: 'name', ['name', 'title'], { name: 'asc' }, or [{ name: 'desc' }]
 */
export const querySortSchema = z
  .union([
    z.string(),
    z.array(z.string()),
    z.record(z.string(), z.enum(['asc', 'desc'])),
    z.array(z.record(z.string(), z.enum(['asc', 'desc']))),
  ])
  .describe('Sort the results by specified fields');

const INTEGER_PATTERN = /^-?\d+$/;

/**
 * Query string values arrive as strings (e.g. `?pagination[page]=2` gives `'2'`).
 * Converts an integer string to a number. Any other value is left as is, so the number schema
 * rejects it (e.g. `'abc'`, `'1.5'` or `'1e3'`).
 */
const queryInteger = (schema: z.ZodNumber) => {
  return z.preprocess((value) => {
    if (typeof value === 'string' && INTEGER_PATTERN.test(value)) {
      return Number(value);
    }

    return value;
  }, schema);
};

const TRUTHY_QUERY_VALUES = new Set<unknown>(['true', 't', '1']);
const FALSY_QUERY_VALUES = new Set<unknown>(['false', 'f', '0']);

/**
 * Converts the string booleans the runtime accepts (see the core-api pagination service) to a
 * boolean, so `'false'` stays `false`. Any other value is left as is for the boolean schema to reject.
 */
const queryBoolean = (schema: z.ZodBoolean) => {
  return z.preprocess((value) => {
    if (TRUTHY_QUERY_VALUES.has(value) === true) {
      return true;
    }

    if (FALSY_QUERY_VALUES.has(value) === true) {
      return false;
    }

    return value;
  }, schema);
};

const NUMERIC_PAGINATION_MEMBERS = new Set(['page', 'pageSize', 'start', 'limit']);

/**
 * A value is empty, as for `isParamEmpty` in the document service, when it is `undefined`, or when
 * the query string has the key but no value: `''` for `?pagination[start]=`, or `null` for
 * `?pagination[start]` with the query parser's `strictNullHandling`.
 */
const isEmptyQueryValue = (value: unknown) => value === undefined || value === null || value === '';

/**
 * Leaves empty pagination values out, as the document service does for empty params
 * (`isParamEmpty`):
 * - an empty container (`?pagination`, `?pagination=`) becomes `{}`
 * - an empty `page`, `pageSize`, `start` or `limit` is removed, so its key is absent from the output
 *   (the pagination services check key presence to pick page-based or offset-based meta)
 * - an `undefined` `withCount` is removed, as an own `withCount: undefined` key reads as `false`
 *
 * This differs from `withDefaultPagination`, which treats `''` as present (`{ limit: '' }` gives a
 * limit of 1). An empty-string or `null` `withCount` is kept, so the boolean schema rejects it as
 * the runtime does.
 */
const omitEmptyPagination = (value: unknown) => {
  if (isEmptyQueryValue(value) === true) {
    return {};
  }

  if (typeof value !== 'object' || Array.isArray(value) === true) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(([key, member]) => {
      if (member === undefined) {
        return false;
      }

      return NUMERIC_PAGINATION_MEMBERS.has(key) === false || isEmptyQueryValue(member) === false;
    })
  );
};

/**
 * Pagination parameter validation
 * Supports both page-based and offset-based pagination.
 *
 * Every member is optional: the runtime fills a missing one with its default
 * (`page` alone uses the default page size). A `limit` of -1 means no limit, or `api.rest.maxLimit`
 * when that is set.
 * Page-based and offset-based members cannot be used together, as the runtime rejects that.
 */
export const paginationSchema = z
  .preprocess(
    omitEmptyPagination,
    z
      .object({
        withCount: queryBoolean(z.boolean().describe('Include total count in response')).optional(),
        page: queryInteger(
          z.number().int().positive().describe('Page number (1-based)')
        ).optional(),
        pageSize: queryInteger(
          z.number().int().positive().describe('Number of entries per page')
        ).optional(),
        start: queryInteger(
          z.number().int().min(0).describe('Number of entries to skip')
        ).optional(),
        limit: queryInteger(
          z
            .number()
            .int()
            .min(-1)
            .describe(
              'Maximum number of entries to return. -1 returns every entry, or api.rest.maxLimit entries when it is set'
            )
        ).optional(),
      })
      .refine(
        (pagination) => {
          const usePagePagination =
            pagination.page !== undefined || pagination.pageSize !== undefined;
          const useOffsetPagination =
            pagination.start !== undefined || pagination.limit !== undefined;

          return (usePagePagination && useOffsetPagination) === false;
        },
        { message: 'Cannot use both page & offset pagination in the same query' }
      )
  )
  .describe('Pagination parameters');

/**
 * Filters parameter validation
 * Supports any object structure for filtering
 */
export const filtersSchema = z.record(z.string(), z.any()).describe('Apply filters to the query');

/**
 * Locale parameter validation
 * Used for internationalization
 */
export const localeSchema = z.string().describe('Specify the locale for localized content');

/**
 * Status parameter validation
 * Used for draft & publish functionality
 */
export const statusSchema = z.enum(['draft', 'published']).describe('Filter by publication status');

/**
 * Search query parameter validation
 * Used for text search functionality
 */
export const searchQuerySchema = z.string().describe('Search query string');

/**
 * Complete collection of all standard query parameter schemas
 * This object provides easy access to all available query parameter validators
 */
export const queryParameterSchemas = {
  fields: queryFieldsSchema,
  populate: queryPopulateSchema,
  sort: querySortSchema,
  pagination: paginationSchema,
  filters: filtersSchema,
  locale: localeSchema,
  status: statusSchema,
  _q: searchQuerySchema,
} as const;

/**
 * Query parameter names supported by Strapi's API
 */
export type QueryParam = keyof typeof queryParameterSchemas;
