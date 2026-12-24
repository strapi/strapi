import { contentTypes as contentTypesUtils } from '@strapi/utils';
import type { sanitize } from '@strapi/utils';
import type { Core, UID } from '@strapi/types';

/**
 * Which of some documents, or of some stored versions, match a filter, for the fields of a
 * caller's conditioned rows. The filter is the resolved condition (never sanitized: it may name
 * private fields), asked of the Document Service like the stored-entry check.
 *
 * By row, each one is a single stored version, so the lookup covers the draft and the published
 * versions in every locale and answers for exactly the rows it was given: a condition that holds on
 * another version or locale of the document grants nothing. A draft & publish type takes one query
 * per status, since the Document Service reads one at a time. A row that comes with a `documentId`
 * is a match only when it is stored under that document, so an entry that holds another document's
 * row id gains nothing. The answer is the `id`s of the matching rows, as strings.
 */
export const createEntryMatcher =
  (strapi: Core.Strapi): NonNullable<sanitize.APIOptions['matchEntries']> =>
  async (query) => {
    const { uid, filter } = query;
    const type = uid as UID.ContentType;

    if (query.rows !== undefined) {
      const { rows } = query;
      const documentOf = new Map(rows.map((row) => [String(row.id), row.documentId]));
      const statuses = contentTypesUtils.hasDraftAndPublish(strapi.getModel(type))
        ? (['draft', 'published'] as const)
        : [undefined];

      const found = await Promise.all(
        statuses.map((status) =>
          strapi.documents(type).findMany({
            filters: { $and: [{ id: { $in: rows.map((row) => row.id) } }, filter] } as never,
            fields: ['id', 'documentId'] as never,
            limit: -1,
            locale: '*',
            ...(status === undefined ? {} : { status }),
          })
        )
      );

      return found
        .flat()
        .filter((entry) => {
          const expected = documentOf.get(String(entry.id));

          return expected === undefined || expected === entry.documentId;
        })
        .map((entry) => String(entry.id));
    }

    const entries = await strapi.documents(type).findMany({
      filters: { $and: [{ documentId: { $in: query.documentIds } }, filter] } as never,
      fields: ['documentId'] as never,
      limit: -1,
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.locale === undefined ? {} : { locale: query.locale }),
    });

    return entries.map((entry) => entry.documentId);
  };
