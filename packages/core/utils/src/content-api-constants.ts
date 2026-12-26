import { constants } from './content-types';

/**
 * Param keys shared by the Content API (query) and the document service (query building).
 * Add new shared params here only; both ALLOWED_QUERY_PARAM_KEYS and ALLOWED_DOCUMENT_PARAM_KEYS derive from this.
 */
export const SHARED_QUERY_PARAM_KEYS = [
  'filters',
  'sort',
  'fields',
  'populate',
  'status',
  'locale',
  'page',
  'pageSize',
  'start',
  'limit',
  '_q',
  'publicationFilter',
  // Deprecated: replaced by `publicationFilter` for richer cohorts; kept for backward compatibility.
  'hasPublishedVersion',
] as const;

/**
 * Core query param keys allowed by the Content API (validate/sanitize query).
 * Used when strictParams is true. User code and plugins can add additional keys via contentAPI.addQueryParams.
 * = SHARED_QUERY_PARAM_KEYS + Content API–only keys (pagination, count, ordering).
 */
export const ALLOWED_QUERY_PARAM_KEYS = [
  ...SHARED_QUERY_PARAM_KEYS,
  'pagination',
  'count',
  'ordering',
] as const;

/**
 * Keys that the database query engine (`strapi.db.query`) reads and that are not Content API
 * query params. The engine also reads `filters`, `limit`, `populate` and others, but those are
 * Content API params and the sanitizers handle them. A sanitized query is often spread into a
 * database call (directly, or through the `query-params` transform, which passes unknown keys
 * through), so these must never come from the client:
 * - `where`, `orderBy`, `select` and `groupBy` would bypass the filters, sort and fields
 *   sanitization.
 * - `data` would reach a write.
 * - `offset` skips no permission check. It is in the list because it is the engine's name for
 *   `pagination[start]`: clients use the validated pagination params, and a raw `offset` would
 *   reach the database next to them unvalidated.
 *
 * The sanitizers drop them at the root of the query and inside `populate`.
 */
export const RAW_DATABASE_QUERY_KEYS = [
  'where',
  'data',
  'select',
  'orderBy',
  'offset',
  'groupBy',
] as const;

/**
 * Root-level body.data keys reserved for core (id, documentId).
 * These cannot be added as custom input params via contentAPI.addInputParams.
 */
export const RESERVED_INPUT_PARAM_KEYS = [
  constants.ID_ATTRIBUTE,
  constants.DOC_ID_ATTRIBUTE,
] as const;
