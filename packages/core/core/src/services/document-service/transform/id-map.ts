import type { Core, Data, UID } from '@strapi/types';
import { async, contentTypes } from '@strapi/utils';

import { isLocalizedContentType } from './relations/utils/i18n';

const hasDraftAndPublish = (uid: UID.CollectionType) => {
  const model = strapi.getModel(uid);
  return contentTypes.hasDraftAndPublish(model);
};

/**
 * TODO: Find a better way to encode keys than this
 * This converts an object into a string by joining its keys and values,
 * so it can be used as a key in a Map.
 *
 * @example
 * const obj = { a: 1, b: 2 };
 * const key = encodeKey(obj);
 *      ^ "a:::1&&b:::2"
 */
const encodeKey = (obj: any) => {
  // Ignore status field for models without draft and publish
  if (!hasDraftAndPublish(obj.uid)) {
    delete obj.status;
  }

  // Sort keys to always keep the same order when encoding
  const keys = Object.keys(obj).sort();
  return keys.map((key) => `${key}:::${obj[key]}`).join('&&');
};

interface KeyFields {
  uid: string;
  documentId: Data.ID;
  locale?: string | null;
  status?: 'draft' | 'published';
}

interface EntryKeyFields {
  uid: UID.Schema;
  id: Data.ID;
}

interface EntryToLoad extends EntryKeyFields {
  status: 'draft' | 'published';
}

interface EntryDocument {
  documentId: Data.DocumentID;
  locale: string | null;
}

const encodeEntryKey = ({ uid, id }: EntryKeyFields) => `${uid}:::${id}`;

export interface IdMap {
  loadedIds: Map<string, string>;
  toLoadIds: Map<string, KeyFields>;
  // Make the Keys type to be the params of add
  add(keys: KeyFields): void;
  addEntry(keys: EntryToLoad): void;
  load(): Promise<void>;
  get(keys: KeyFields): string | undefined;
  getEntry(keys: EntryKeyFields): EntryDocument | undefined;
  clear(): void;
}

/**
 * Holds a registry of document ids and their corresponding entity ids.
 */
const createIdMap = ({ strapi }: { strapi: Core.Strapi }): IdMap => {
  const loadedIds = new Map();
  const toLoadIds = new Map();
  const loadedEntries = new Map<string, EntryDocument>();
  const toLoadEntries = new Map<string, EntryToLoad>();

  // One connection inside a transaction: pg rejects overlapping `client.query()` calls, so run these one at a time there
  const runGroups = async <T>(groups: T[], loadGroup: (group: T) => Promise<void>) => {
    if (strapi?.db?.inTransaction?.()) {
      for (const group of groups) {
        await loadGroup(group);
      }
    } else {
      await async.map(groups, loadGroup);
    }
  };

  const add = (keyFields: KeyFields) => {
    const key = encodeKey({ status: 'published', locale: null, ...keyFields });

    // If the id is already loaded, do nothing
    if (loadedIds.has(key)) return;
    // If the id is already in the toLoadIds, do nothing
    if (toLoadIds.has(key)) return;

    // Add the id to the toLoadIds
    toLoadIds.set(key, keyFields);
  };

  const addEntryDocument = ({ uid, id, status }: EntryToLoad) => {
    const entry = loadedEntries.get(encodeEntryKey({ uid, id }));

    if (entry) {
      add({ uid, documentId: entry.documentId, locale: entry.locale, status });
    }
  };

  const loadEntries = async () => {
    const entriesToLoad = Array.from(toLoadEntries.values());

    if (entriesToLoad.length === 0) return;

    const idsByUid = new Map<UID.Schema, Map<string, Data.ID>>();
    entriesToLoad.forEach(({ uid, id }) => {
      const ids = idsByUid.get(uid) ?? new Map<string, Data.ID>();
      ids.set(String(id), id);
      idsByUid.set(uid, ids);
    });

    await runGroups(Array.from(idsByUid.entries()), async ([uid, idsByKey]) => {
      const ids = Array.from(idsByKey.values());
      const isLocalized = isLocalizedContentType(uid);
      const select = ['id', 'documentId', 'publishedAt'];
      if (isLocalized) select.push('locale');

      const result = await strapi?.db?.query(uid).findMany({ select, where: { id: { $in: ids } } });

      result?.forEach(({ id, documentId, locale, publishedAt }: any) => {
        const entryLocale = isLocalized ? (locale ?? null) : null;

        loadedEntries.set(encodeEntryKey({ uid, id }), { documentId, locale: entryLocale });
        loadedIds.set(
          encodeKey({
            uid,
            documentId,
            locale: entryLocale,
            status: publishedAt ? 'published' : 'draft',
          }),
          id
        );
      });
    });

    entriesToLoad.forEach(addEntryDocument);
    toLoadEntries.clear();
  };

  return {
    loadedIds,
    toLoadIds,
    /**
     * Register a new document id and its corresponding entity id.
     */
    add,

    addEntry(entry: EntryToLoad) {
      if (loadedEntries.has(encodeEntryKey(entry))) {
        addEntryDocument(entry);
        return;
      }

      toLoadEntries.set(`${encodeEntryKey(entry)}:::${entry.status}`, entry);
    },

    /**
     * Load all ids from the registry.
     */
    async load() {
      await loadEntries();

      // Document Id to Entry Id queries are batched by its uid and locale
      // TODO: Add publication state too
      const loadIdValues = Array.from(toLoadIds.values());

      // 1. Group ids to query together
      const idsByUidAndLocale = loadIdValues.reduce((acc, { documentId, ...rest }) => {
        const key = encodeKey(rest);
        const ids = acc[key] || { ...rest, documentIds: [] };
        ids.documentIds.push(documentId);
        return { ...acc, [key]: ids };
      }, {});

      // 2. Query ids
      const loadGroup = async ({ uid, locale, documentIds, status }: any) => {
        const findParams = {
          select: ['id', 'documentId', 'publishedAt'],
          where: {
            documentId: { $in: documentIds },
          },
        } as any;

        // Without a localization provider, the model has no `locale` column
        if (isLocalizedContentType(uid)) {
          findParams.select.push('locale');
          findParams.where.locale = locale || null;
        }

        if (hasDraftAndPublish(uid)) {
          findParams.where.publishedAt = status === 'draft' ? null : { $ne: null };
        }

        const result = await strapi?.db?.query(uid).findMany(findParams);

        // 3. Store result in loadedIds
        result?.forEach(({ documentId, id, locale: entryLocale, publishedAt }: any) => {
          const key = encodeKey({
            documentId,
            uid,
            locale: isLocalizedContentType(uid) ? entryLocale : null,
            status: publishedAt ? 'published' : 'draft',
          });
          loadedIds.set(key, id);
        });
      };

      await runGroups(Object.values(idsByUidAndLocale), loadGroup);

      // 4. Clear toLoadIds
      toLoadIds.clear();
    },

    /**
     * Get the entity id for a given document id.
     */
    get(keys: KeyFields) {
      const key = encodeKey({ status: 'published', locale: null, ...keys });
      return loadedIds.get(key);
    },

    getEntry(keys: EntryKeyFields) {
      return loadedEntries.get(encodeEntryKey(keys));
    },

    /**
     * Clear the registry.
     */
    clear() {
      loadedIds.clear();
      toLoadIds.clear();
      loadedEntries.clear();
      toLoadEntries.clear();
    },
  };
};

export { createIdMap };
