import type { Model } from './types';
import { ApplicationError, ValidationError } from './errors';
import { hasDraftAndPublish } from './content-types';

export type PublicationFilterMode =
  | 'never-published'
  | 'has-published-version'
  | 'modified'
  | 'unmodified'
  | 'never-published-document'
  | 'has-published-version-document'
  | 'published-without-draft'
  | 'published-with-draft';

const ALLOWED: PublicationFilterMode[] = [
  'never-published',
  'has-published-version',
  'modified',
  'unmodified',
  'never-published-document',
  'has-published-version-document',
  'published-without-draft',
  'published-with-draft',
];

export const parsePublicationFilter = (value: unknown): PublicationFilterMode | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === 'string' && (ALLOWED as string[]).includes(value)) {
    return value as PublicationFilterMode;
  }

  throw new ValidationError(
    `Invalid value for 'publicationFilter'. Expected one of: ${ALLOWED.join(', ')}.`
  );
};

type QueryParamDetails = { source?: string; param?: string; [key: string]: unknown };

/**
 * Validates a `publicationFilter` query value for Content API `validate.query` / `sanitize.query`.
 * Attaches `details.source` and `details.param` so HTTP layer maps to 400 with correct field context.
 */
export const validatePublicationFilterQueryParam = (value: unknown): void => {
  if (value === undefined || value === null) {
    return;
  }

  try {
    parsePublicationFilter(value);
  } catch (e) {
    if (e instanceof ValidationError) {
      const prev = e.details as QueryParamDetails | undefined;
      e.details = {
        ...(prev && typeof prev === 'object' ? prev : {}),
        source: 'query',
        param: 'publicationFilter',
      };
    }
    throw e;
  }
};

const columnName = (meta: any, attr: string): string => {
  const a = meta?.attributes?.[attr];
  if (!a) {
    throw new ApplicationError(
      `Cannot build publicationFilter SQL: attribute '${attr}' is missing from metadata for table '${meta?.tableName ?? '<unknown>'}'.`
    );
  }
  if (!('columnName' in a) || !a.columnName) {
    throw new ApplicationError(
      `Cannot build publicationFilter SQL: attribute '${attr}' on table '${meta?.tableName ?? '<unknown>'}' has no resolved columnName.`
    );
  }
  return a.columnName as string;
};

/**
 * The `sql` template tag of `@strapi/database` (Drizzle's). Passed in, rather than imported, as
 * `@strapi/utils` does not depend on the database layer.
 */
export interface PublicationFilterSqlTag {
  (strings: TemplateStringsArray, ...params: any[]): unknown;
  identifier(value: string): unknown;
}

/**
 * Extra `id IN (subquery)` filter for publicationFilter, scoped to (documentId, locale) when i18n is enabled.
 * Document-scoped modes use `documentId` only. Returns null when the model does not use draft & publish.
 *
 * Every identifier comes from the model metadata and is quoted; no user input reaches the SQL.
 */
export const buildPublicationFilterWhere = (
  sql: PublicationFilterSqlTag,
  meta: any,
  model: Model | undefined,
  mode: PublicationFilterMode,
  status: 'draft' | 'published'
): Record<string, unknown> | null => {
  if (!model || !hasDraftAndPublish(model)) {
    return null;
  }

  const idCol = columnName(meta, 'id');
  const docCol = columnName(meta, 'documentId');
  const pubCol = columnName(meta, 'publishedAt');
  const updatedCol = columnName(meta, 'updatedAt');
  const hasLocale = Boolean(meta.attributes.locale);
  const localeCol = hasLocale ? columnName(meta, 'locale') : null;
  const table = sql.identifier(meta.tableName);

  /** `alias.column`, quoted */
  const ref = (alias: 'd' | 'p', column: string) =>
    sql`${sql.identifier(alias)}.${sql.identifier(column)}`;

  const documentOn = (a: 'd' | 'p', b: 'd' | 'p') => sql`${ref(a, docCol)} = ${ref(b, docCol)}`;

  const pairOn = (a: 'd' | 'p', b: 'd' | 'p') => {
    if (!localeCol) {
      return documentOn(a, b);
    }
    return sql`${documentOn(a, b)} AND (${ref(a, localeCol)} = ${ref(b, localeCol)} OR (${ref(
      a,
      localeCol
    )} IS NULL AND ${ref(b, localeCol)} IS NULL))`;
  };

  const idIn = (sub: unknown) => ({ id: { $in: sql`(${sub})` } });

  const emptyIdSelection = () =>
    idIn(sql`select ${sql.identifier(idCol)} from ${table} where 0 = 1`);

  type Version = 'd' | 'p';

  /**
   * Ids of the `outer` versions (d: draft, p: published) for which a matching `inner` version
   * exists (or not), optionally comparing their update times.
   */
  const select = (
    outer: Version,
    { exists, on, compare }: { exists: boolean; on: typeof pairOn; compare?: '>' | '<=' }
  ) => {
    const inner: Version = outer === 'd' ? 'p' : 'd';
    const isNull = (alias: Version) =>
      alias === 'd' ? sql`${ref('d', pubCol)} IS NULL` : sql`${ref('p', pubCol)} IS NOT NULL`;
    const comparisons = {
      '>': sql` AND ${ref('d', updatedCol)} > ${ref('p', updatedCol)}`,
      '<=': sql` AND ${ref('d', updatedCol)} <= ${ref('p', updatedCol)}`,
    };
    const updated = compare ? comparisons[compare] : sql``;
    const existence = exists ? sql`EXISTS` : sql`NOT EXISTS`;

    return idIn(
      sql`select ${ref(outer, idCol)} from ${table} as ${sql.identifier(outer)} where ${isNull(
        outer
      )} and ${existence} (select 1 from ${table} as ${sql.identifier(inner)} where ${on(
        inner,
        outer
      )} and ${isNull(inner)}${updated})`
    );
  };

  const target: Version = status === 'draft' ? 'd' : 'p';

  switch (mode) {
    case 'never-published':
      return status === 'published'
        ? emptyIdSelection()
        : select('d', { exists: false, on: pairOn });
    case 'has-published-version':
      return select(target, { exists: true, on: pairOn });
    case 'modified':
      return select(target, { exists: true, on: pairOn, compare: '>' });
    case 'unmodified':
      return select(target, { exists: true, on: pairOn, compare: '<=' });
    case 'never-published-document':
      return status === 'published'
        ? emptyIdSelection()
        : select('d', { exists: false, on: documentOn });
    case 'has-published-version-document':
      return select(target, { exists: true, on: documentOn });
    case 'published-without-draft':
      return status === 'draft' ? emptyIdSelection() : select('p', { exists: false, on: pairOn });
    case 'published-with-draft':
      return status === 'draft' ? emptyIdSelection() : select('p', { exists: true, on: pairOn });
    default:
      return null;
  }
};
