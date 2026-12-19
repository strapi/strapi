import type { Schema, UID } from '@strapi/types';

import { contentTypes, hasSort } from '@strapi/utils';
import * as z from 'zod/v4';

// eslint-disable-next-line import/no-cycle
import { createAttributesInputSchema, createAttributesSchema } from './mappers';
import { AbstractCoreRouteValidator } from './common';

/** REST query param names. `hasPublishedVersion` is deprecated in favor of `publicationFilter`. */
export type QueryParam =
  | 'fields'
  | 'populate'
  | 'sort'
  | 'status'
  | 'publicationFilter'
  | 'hasPublishedVersion'
  | 'locale'
  | 'pagination'
  | 'filters'
  | '_q';

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && Array.isArray(value) === false;
};

const isSortDirection = (value: string) => /^(?:asc|desc)$/i.test(value.trim());

/**
 * Whether a sort string is valid for the runtime (`convertStringSortQueryParam`): each
 * comma-separated segment is `field` or `field:direction`. Blank segments are ignored.
 */
const isValidSortString = (sort: string) => {
  return sort
    .split(',')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment.split(':')[0].trim().length > 0)
    .every((segment) => isSortDirection(segment.split(':')[1] ?? 'asc'));
};

/**
 * Whether a sort object is valid for the runtime (`convertNestedSortQueryParam`): each value is a
 * direction, a blank string (ignored), or a nested sort object.
 */
const isValidSortObject = (sort: Record<string, unknown>): boolean => {
  return Object.values(sort).every((order) => {
    if (typeof order === 'string') {
      return order.trim().length === 0 || isSortDirection(order);
    }

    return isPlainRecord(order) === true && isValidSortObject(order);
  });
};

/**
 * Whether a sort that holds a field to sort on is valid for the runtime (`convertSortQueryParams`).
 */
const isValidSort = (sort: unknown): boolean => {
  if (typeof sort === 'string') {
    return isValidSortString(sort);
  }

  if (Array.isArray(sort) === true) {
    const items = sort as unknown[];

    if (items.every((item) => typeof item === 'string') === true) {
      return items.every((item) => isValidSortString(item as string));
    }

    return items.every((item) => isPlainRecord(item) === true && isValidSortObject(item));
  }

  return isPlainRecord(sort) === true && isValidSortObject(sort);
};

/**
 * A query parameter that can be absent or `null`. The description moves to the outer schema, so
 * the OpenAPI document keeps it on the parameter.
 */
const nullableQueryParam = (schema: z.ZodType) => {
  return schema
    .nullable()
    .optional()
    .describe(schema.description ?? '');
};

/**
 * A validator for core content-type routes.
 *
 * Provides validation schemas and utilities for handling content-type-specific route validation.
 * Extends the base AbstractRouteValidator with schema-aware validation for Strapi content types.
 *
 * @example
 * ```ts
 * const strapi = // ... strapi instance
 * const uid = 'api::article.article'
 * const validator = new CoreContentTypeRouteValidator(strapi, uid);
 *
 * // Get validation schema for document
 * const documentSchema = validator.document;
 *
 * // Validate query parameters with schema awareness
 * const querySchema = validator.queryParams(['fields', 'populate', 'sort']);
 * ```
 */
export class CoreContentTypeRouteValidator extends AbstractCoreRouteValidator<UID.ContentType> {
  /**
   * Generates a validation schema for document IDs
   *
   * Document IDs are strings. Strapi generates them with cuid2, but older data and imports can hold
   * other formats, so the schema does not enforce a pattern.
   *
   * @returns A schema that validates document IDs
   *
   * @example
   * ```ts
   * const validator = new CoreContentTypeRouteValidator(strapi, uid);
   * const idSchema = validator.documentID;
   * ```
   */
  get documentID() {
    return z.string().describe('The document ID');
  }

  /**
   * Generates a comprehensive validation schema for a single document.
   *
   * Combines scalar fields and populatable fields into a single schema.
   *
   * @returns A schema for validating complete documents
   *
   * @example
   * ```ts
   * const validator = new CoreContentTypeRouteValidator(strapi, uid);
   * const docSchema = validator.document;
   * ```
   */
  get document() {
    const entries = Object.entries({ ...this._scalarFields, ...this._populatableFields });

    const sanitizedAttributes = entries
      // Remove passwords from the attribute list
      .filter(([, attribute]) => !['password'].includes(attribute.type));

    // Merge all attributes into a single schema
    const attributesSchema = createAttributesSchema(this._strapi, sanitizedAttributes);

    return z
      .object({
        documentId: this.documentID,
        id: z.union([z.string(), z.number()]),
      })
      .extend(attributesSchema.shape);
  }

  /**
   * Generates a validation schema for an array of documents
   *
   * @returns A schema for validating arrays of documents
   *
   * @example
   * ```ts
   * const validator = new CoreContentTypeRouteValidator(strapi, uid);
   * const docsSchema = validator.documents;
   * ```
   */
  get documents() {
    return z.array(this.document);
  }

  /**
   * Lists the given field names for a query parameter description.
   */
  private describeFieldNames(description: string, fieldNames: string[]) {
    if (fieldNames.length === 0) {
      return description;
    }

    return `${description}. Available fields: ${fieldNames.join(', ')}`;
  }

  /**
   * Fields validation.
   *
   * Accepts every shape the content API reads (`convert-query-params`): a field name, a
   * comma-separated list, or an array of either. Field names are checked by the query validator,
   * which also accepts `id` and `documentId`.
   */
  protected get schemaAwareQueryFields() {
    return z
      .union([
        z.string().describe('A field name, or a comma-separated list of field names'),
        z.array(z.string()).describe('A list of field names'),
      ])
      .describe(
        this.describeFieldNames(
          `The fields to return, this doesn't include populatable fields like relations, components, files, or dynamic zones`,
          ['id', 'documentId', ...Object.keys(this._scalarFields)]
        )
      );
  }

  /**
   * Populate validation.
   *
   * Accepts every shape the content API reads (`convert-query-params`): `*`, a field name, a
   * comma-separated list, an array of those, or an object that configures each populated field
   * (`fields`, `filters`, `sort`, nested `populate`, `on` for dynamic zones, or `true`).
   */
  protected get schemaAwareQueryPopulate() {
    const wildcardPopulate = z
      .literal('*')
      .describe(
        'Populate all the first level relations, components, files, and dynamic zones for the entry'
      );

    const stringPopulate = z
      .string()
      .describe(
        'Populate a relation, component, file, or dynamic zone, or a comma-separated list of them'
      );

    const multiPopulate = z
      .array(z.string())
      .describe('Populate a selection of multiple relations, components, files, or dynamic zones');

    const objectPopulate = z
      .record(z.string(), z.unknown())
      .describe(
        'Populate relations, components, files, or dynamic zones, with options for each of them'
      );

    return z
      .union([wildcardPopulate, stringPopulate, multiPopulate, objectPopulate])
      .describe(
        this.describeFieldNames(
          'The relations, components, files, or dynamic zones to populate',
          Object.keys(this._populatableFields)
        )
      );
  }

  /**
   * Sort validation.
   *
   * Accepts every shape the content API reads (`convert-query-params`): `field`, `field:desc`, a
   * comma-separated list, an array of those, or `{ field: 'desc' }` objects, nested for relations.
   * A sort with no field to sort on (`sort[title]=`, a bare `sort[]`) is ignored by the runtime,
   * so it passes. Otherwise the directions must be valid, as the runtime throws on any other.
   */
  protected get schemaAwareQuerySort() {
    const sortObject = z
      .record(z.string(), z.union([z.string(), z.record(z.string(), z.unknown())]).nullable())
      .describe('Sort directions by field, nested for relations: { title: "desc" }');

    return z
      .union([
        z.string().describe('A field, with an optional direction: "title" or "title:desc"'),
        z
          .array(z.string().nullable())
          .describe('A list of fields, each with an optional direction'),
        sortObject,
        z.array(sortObject.nullable()),
      ])
      .refine(
        (sort) => hasSort(sort) === false || isValidSort(sort),
        'Invalid sort: directions must be asc or desc'
      )
      .describe(
        this.describeFieldNames(
          'Sort the result. Separate several fields with commas: "title:asc,createdAt:desc"',
          ['id', 'documentId', ...Object.keys(this._scalarFields)]
        )
      );
  }

  /**
   * Filters validation.
   *
   * Filters can use attributes, relations, `id`, `documentId` and logical operators (`$and`,
   * `$or`, `$not`) as keys. The query validator checks them against the model.
   */
  protected get schemaAwareFilters() {
    return z
      .record(z.string(), z.unknown())
      .describe(
        this.describeFieldNames(
          'Filters to apply to the query, by attribute, relation, `id` or `documentId`, combined with `$and`, `$or` and `$not`',
          ['id', 'documentId', ...Object.keys(this._scalarFields)]
        )
      );
  }

  get locale() {
    return z.string().describe('Select a locale');
  }

  get status() {
    return z
      .enum(['draft', 'published'])
      .describe('Fetch documents based on their status. Default to "published" if not specified.');
  }

  get publicationFilter() {
    return z
      .enum([
        'never-published',
        'has-published-version',
        'modified',
        'unmodified',
        'never-published-document',
        'has-published-version-document',
        'published-without-draft',
        'published-with-draft',
      ])
      .describe(
        'Derived publication cohort: pair-scoped (per documentId+locale), document-scoped variants (-document), or published-slice diagnostics (published-without-draft / published-with-draft)'
      );
  }

  /** @deprecated Use `publicationFilter` instead (`never-published`, `has-published-version`, …). */
  get hasPublishedVersion() {
    return z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .describe(
        '[Deprecated: prefer publicationFilter] Filter documents by whether they have a published version. Use with status=draft to find documents that have never been published'
      );
  }

  get data() {
    const isWritableAttribute = ([attributeName]: [string, Schema.Attribute.AnyAttribute]) => {
      return contentTypes.isWritableAttribute(this._schema, attributeName);
    };

    const entries = Object.entries({ ...this._scalarFields, ...this._populatableFields });

    const sanitizedAttributes = entries
      // Remove non-writable attributes
      .filter(isWritableAttribute);

    return createAttributesInputSchema(this._strapi, sanitizedAttributes);
  }

  get query() {
    return z.string();
  }

  get body() {
    return z.object({ data: this.data });
  }

  get partialBody() {
    return z.object({ data: this.data.partial() });
  }

  /**
   * Creates validation schemas for query parameters
   *
   * @param params - Array of query parameters to validate ('fields', 'populate', 'sort', ...)
   * @returns Object containing validation schemas for requested parameters
   *
   * @example
   * ```ts
   * const validator = new CoreContentTypeRouteValidator(strapi, uid);
   * const querySchemas = validator.queryParams(['fields', 'populate']);
   * ```
   */
  queryParams(params: QueryParam[]): Partial<Record<QueryParam, z.Schema>> {
    // A bare `?fields`, `?populate`, `?sort` or `?filters` is `null` (the query parser uses
    // `strictNullHandling`), and the runtime ignores it
    const map: Record<QueryParam, () => z.Schema> = {
      fields: () => nullableQueryParam(this.schemaAwareQueryFields),
      populate: () => nullableQueryParam(this.schemaAwareQueryPopulate),
      sort: () => nullableQueryParam(this.schemaAwareQuerySort),
      filters: () => nullableQueryParam(this.schemaAwareFilters),
      locale: () => this.locale.optional(),
      pagination: () => this.pagination.optional(),
      status: () => this.status.optional(),
      publicationFilter: () => this.publicationFilter.optional(),
      hasPublishedVersion: () => this.hasPublishedVersion.optional(),
      _q: () => this.query.optional(),
    } as const;

    return params.reduce(
      (acc, param) => ({ ...acc, [param]: map[param]() }),
      {} as Partial<Record<QueryParam, z.Schema>>
    );
  }
}
