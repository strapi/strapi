import type { Core, UID } from '@strapi/types';

import type { ReadRules } from './related-permissions';

type Entry = { id?: unknown; [key: string]: unknown };

/**
 * Fields kept on an entry the user can't read, so it can still be identified and given a status.
 */
export const READ_ENTRY_BASE_FIELDS = ['id', 'documentId', 'locale', 'publishedAt', 'updatedAt'];

/**
 * The entry ids are bound as query parameters, so they are queried in batches that stay well
 * below the bind parameter limit of every supported database.
 */
const ENTRIES_BATCH_SIZE = 500;

const pick = (entry: Entry, fields: string[]): Entry =>
  Object.fromEntries(
    fields.filter((field) => field in entry).map((field) => [field, entry[field]])
  );

const chunk = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  );

/**
 * Sanitizes entries of a content type with the user's read rules on it (see the `readRules` of
 * the permission checker), for entries loaded without the attributes the read conditions use
 * (e.g. the creator of the entry).
 *
 * When the rules have conditions, those attributes are loaded with one query per batch of ids,
 * so that only the rules matching an entry grant its fields. An entry the user can't read only
 * keeps the fields identifying it. A readable entry keeps these fields too.
 */
export const sanitizeEntriesWithReadRules = async ({
  strapi,
  uid,
  readRules,
  entries,
}: {
  strapi: Core.Strapi;
  uid: UID.Schema;
  readRules: ReadRules;
  entries: Entry[];
}): Promise<Entry[]> => {
  const pickBaseFields = (entry: Entry) => pick(entry, READ_ENTRY_BASE_FIELDS);

  if (readRules.cannotRead()) {
    return entries.map(pickBaseFields);
  }

  const sanitizeReadableEntry = async (entry: Entry, conditionsEntity?: Entry): Promise<Entry> => ({
    ...pickBaseFields(entry),
    ...((await readRules.sanitizeFields(entry, conditionsEntity)) as Entry),
  });

  if (!(await readRules.requiresEntity())) {
    return Promise.all(entries.map((entry) => sanitizeReadableEntry(entry)));
  }

  const ids = [
    ...new Set(entries.map((entry) => entry.id).filter((id) => id !== undefined && id !== null)),
  ];
  const conditionsEntities = new Map<unknown, Entry>();

  if (ids.length > 0) {
    const { select, populate } = await readRules.getConditionsQuery();

    for (const idsBatch of chunk(ids, ENTRIES_BATCH_SIZE)) {
      const results: Entry[] = await strapi.db.query(uid).findMany(
        strapi.get('query-params').transform(uid, {
          fields: select,
          filters: { id: { $in: idsBatch } },
          populate,
        })
      );

      results.forEach((result) => conditionsEntities.set(result.id, result));
    }
  }

  return Promise.all(
    entries.map((entry) => {
      const conditionsEntity = conditionsEntities.get(entry.id);

      if (!conditionsEntity || !readRules.canRead(conditionsEntity)) {
        return pickBaseFields(entry);
      }

      return sanitizeReadableEntry(entry, conditionsEntity);
    })
  );
};
