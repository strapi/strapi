import type { Core, Schema, UID } from '@strapi/types';
import {
  contentTypes,
  errors,
  parsePublicationFilter,
  type PublicationFilterMode,
} from '@strapi/utils';
import { drizzleOrm } from '@strapi/database';

const { sql } = drizzleOrm;

type SQL = ReturnType<typeof sql>;
type Database = Core.Strapi['db'];
type Meta = ReturnType<Database['metadata']['get']>;

export { parsePublicationFilter };
export type { PublicationFilterMode };

const columnName = (meta: Meta, attr: string): string => {
  const a = meta?.attributes?.[attr];
  if (!a) {
    throw new errors.ApplicationError(
      `Cannot build publicationFilter SQL: attribute '${attr}' is missing from metadata for table '${meta?.tableName ?? '<unknown>'}'.`
    );
  }
  if (!('columnName' in a) || !a.columnName) {
    throw new errors.ApplicationError(
      `Cannot build publicationFilter SQL: attribute '${attr}' on table '${meta?.tableName ?? '<unknown>'}' has no resolved columnName.`
    );
  }
  return a.columnName as string;
};

/**
 * Extra `id IN (subquery)` filter for publicationFilter, scoped to (documentId, locale) when i18n
 * is enabled. Document-scoped modes use `documentId` only. Returns null when the model does not use
 * draft & publish.
 *
 * The subquery is a Drizzle `sql` value: Strapi's query builder accepts it as an `$in` value on
 * both query engines. The table is compared with itself under the aliases `d` (draft) and `p`
 * (published), so the query is written as SQL rather than with Drizzle's builders.
 */
export const buildPublicationFilterCondition = (
  db: Database,
  meta: Meta,
  model: Schema.ContentType | Schema.Component | undefined,
  mode: PublicationFilterMode,
  status: 'draft' | 'published'
): Record<string, unknown> | null => {
  if (!model || !contentTypes.hasDraftAndPublish(model)) {
    return null;
  }

  const table = db.table(meta.tableName);
  const idCol = columnName(meta, 'id');
  const docCol = columnName(meta, 'documentId');
  const pubCol = columnName(meta, 'publishedAt');
  const updatedCol = columnName(meta, 'updatedAt');
  const hasLocale = Boolean(meta.attributes.locale);
  const localeCol = hasLocale ? columnName(meta, 'locale') : null;

  /** `alias.column` */
  const col = (alias: string, column: string) =>
    sql`${sql.identifier(alias)}.${sql.identifier(column)}`;

  /** `<table> as alias` */
  const from = (alias: string) => sql`${table} as ${sql.identifier(alias)}`;

  const documentOn = (aliasA: string, aliasB: string) =>
    sql`${col(aliasA, docCol)} = ${col(aliasB, docCol)}`;

  const pairOn = (aliasA: string, aliasB: string) => {
    if (!localeCol) {
      return documentOn(aliasA, aliasB);
    }
    return sql`${documentOn(aliasA, aliasB)} AND (${col(aliasA, localeCol)} = ${col(aliasB, localeCol)} OR (${col(aliasA, localeCol)} IS NULL AND ${col(aliasB, localeCol)} IS NULL))`;
  };

  const isDraft = (alias: string) => sql`${col(alias, pubCol)} IS NULL`;
  const isPublished = (alias: string) => sql`${col(alias, pubCol)} IS NOT NULL`;
  const draftNewer = sql`${col('d', updatedCol)} > ${col('p', updatedCol)}`;
  const draftNotNewer = sql`${col('d', updatedCol)} <= ${col('p', updatedCol)}`;

  /**
   * Ids of the rows under `outer` matching `outerWhere`, for which a row under `inner` matching
   * `innerWhere` exists (or, with `negate`, does not exist).
   */
  const ids = (
    outer: string,
    outerWhere: SQL,
    inner: string,
    innerWhere: SQL,
    negate = false
  ): SQL =>
    sql`select ${col(outer, idCol)} from ${from(outer)} where ${outerWhere} and ${sql.raw(
      negate ? 'not exists' : 'exists'
    )} (select 1 from ${from(inner)} where ${innerWhere})`;

  const emptyIdSelection = () => sql`select ${col('e', idCol)} from ${from('e')} where 0 = 1`;

  const idIn = (sub: SQL) => ({ id: { $in: sub } });

  switch (mode) {
    case 'never-published': {
      if (status === 'published') {
        return idIn(emptyIdSelection());
      }

      return idIn(
        ids('d', isDraft('d'), 'p', sql`${pairOn('p', 'd')} AND ${isPublished('p')}`, true)
      );
    }

    case 'has-published-version': {
      if (status === 'draft') {
        return idIn(ids('d', isDraft('d'), 'p', sql`${pairOn('p', 'd')} AND ${isPublished('p')}`));
      }

      return idIn(ids('p', isPublished('p'), 'd', sql`${pairOn('d', 'p')} AND ${isDraft('d')}`));
    }

    case 'modified': {
      if (status === 'draft') {
        return idIn(
          ids(
            'd',
            isDraft('d'),
            'p',
            sql`${pairOn('p', 'd')} AND ${isPublished('p')} AND ${draftNewer}`
          )
        );
      }

      return idIn(
        ids(
          'p',
          isPublished('p'),
          'd',
          sql`${pairOn('d', 'p')} AND ${isDraft('d')} AND ${draftNewer}`
        )
      );
    }

    case 'unmodified': {
      if (status === 'draft') {
        return idIn(
          ids(
            'd',
            isDraft('d'),
            'p',
            sql`${pairOn('p', 'd')} AND ${isPublished('p')} AND ${draftNotNewer}`
          )
        );
      }

      return idIn(
        ids(
          'p',
          isPublished('p'),
          'd',
          sql`${pairOn('d', 'p')} AND ${isDraft('d')} AND ${draftNotNewer}`
        )
      );
    }

    case 'never-published-document': {
      if (status === 'published') {
        return idIn(emptyIdSelection());
      }

      return idIn(
        ids('d', isDraft('d'), 'p', sql`${documentOn('p', 'd')} AND ${isPublished('p')}`, true)
      );
    }

    case 'has-published-version-document': {
      if (status === 'draft') {
        return idIn(
          ids('d', isDraft('d'), 'p', sql`${documentOn('p', 'd')} AND ${isPublished('p')}`)
        );
      }

      return idIn(
        ids('p', isPublished('p'), 'd', sql`${documentOn('d', 'p')} AND ${isDraft('d')}`)
      );
    }

    case 'published-without-draft': {
      if (status === 'draft') {
        return idIn(emptyIdSelection());
      }

      return idIn(
        ids('p', isPublished('p'), 'd', sql`${pairOn('d', 'p')} AND ${isDraft('d')}`, true)
      );
    }

    case 'published-with-draft': {
      if (status === 'draft') {
        return idIn(emptyIdSelection());
      }

      return idIn(ids('p', isPublished('p'), 'd', sql`${pairOn('d', 'p')} AND ${isDraft('d')}`));
    }

    default: {
      return null;
    }
  }
};

export const getPublicationFilterCondition = (
  uid: UID.Schema,
  mode: PublicationFilterMode,
  status: 'draft' | 'published'
): Record<string, unknown> | null => {
  const model = strapi.getModel(uid);

  if (!model || !contentTypes.hasDraftAndPublish(model)) {
    return null;
  }

  return buildPublicationFilterCondition(
    strapi.db,
    strapi.db.metadata.get(uid),
    model,
    mode,
    status
  );
};
