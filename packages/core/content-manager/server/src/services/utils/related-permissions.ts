import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { isOperator, isOperatorOfType, traverse, traverseEntity } from '@strapi/utils';

import type { Core, UID } from '@strapi/types';
import type { queryParams } from '@strapi/utils';

type Entry = { id?: unknown; __type?: string; [key: string]: unknown };

/**
 * One read rule of a content type (the rules without conditions are grouped into one rule).
 */
export interface ReadRule {
  /** Removes the filters on fields the rule doesn't grant. */
  sanitizeFilters(filters: unknown): Promise<unknown>;
  /** The filters matching the entries the rule applies to, undefined when it applies to all. */
  conditions: unknown;
}

/**
 * The read rules of a content type, given by its permission checker, used for the entries,
 * filters and sorts of a relation to that content type.
 */
export interface ReadRules {
  cannotRead(): boolean;
  /** Tells if the read rules have conditions, so that an entry is needed to check them. */
  requiresEntity(): Promise<boolean>;
  /** The columns and the populate of the attributes the read conditions use. */
  getConditionsQuery(): Promise<{
    select: string[];
    populate: Core.IsStrict extends true ? queryParams.Params['populate'] : unknown;
  }>;
  /** Tells if the user can read an entry, given the attributes the read conditions use. */
  canRead(conditionsEntity: Entry): boolean;
  /**
   * Removes the fields the user can't read from an entry. With the attributes the read
   * conditions use, only the rules matching the entry grant fields. Without them, every rule
   * grants fields, so it is only used when the rules have no conditions.
   */
  sanitizeFields(entry: Entry, conditionsEntity?: Entry): Promise<unknown>;
  /** Removes the filters on fields that none of the read rules grant. */
  sanitizeFilters(filters: unknown): Promise<unknown>;
  /** The read rules one by one, or undefined when they can't be applied one by one. */
  getRules(): Promise<ReadRule[] | undefined>;
  /** Removes the sorts on fields that no read rule without conditions grants. */
  sanitizeSort(
    sort: unknown
  ): Promise<Core.IsStrict extends true ? queryParams.Params['sort'] : unknown>;
}

/**
 * Fields kept on a related entry the user can't read, so it can still be identified. `__type`
 * gives the content type of the entries of polymorphic relations.
 */
const RELATED_ENTRY_BASE_FIELDS = [
  'id',
  'documentId',
  'locale',
  'publishedAt',
  'updatedAt',
  '__type',
];

/**
 * Fields of a related entry that a relation filter can use whatever the read rules: they are
 * returned for the related entries the user can't read too.
 */
const RELATION_IDENTITY_FIELDS = new Set(['id', 'documentId']);

/**
 * The related entry ids are bound as query parameters, so they are queried in batches that stay
 * well below the bind parameter limit of every supported database.
 */
const RELATED_ENTRIES_BATCH_SIZE = 500;

/**
 * A relation filter is replaced by a placeholder until the whole filters are traversed, so that
 * the traversal doesn't change the read conditions added to it.
 */
const PLACEHOLDER_PREFIX = '__strapi_related_filter__';

const LOGICAL_OPERATORS = new Set(['$and', '$or', '$not']);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return prototype === null || prototype === Object.prototype;
};

const isEmptyValue = (value: unknown) =>
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (isPlainObject(value) && Object.keys(value).length === 0);

/**
 * Tells if a sort has no field to sort on (the traversal leaves removed relation sorts as
 * undefined values in object sorts).
 */
const isEmptySort = (sort: unknown): boolean =>
  isEmptyValue(sort) ||
  (isPlainObject(sort) && Object.values(sort).every(isEmptySort)) ||
  (Array.isArray(sort) && sort.every(isEmptySort));

const pick = (entry: Entry, fields: string[]) =>
  Object.fromEntries(
    fields.filter((field) => field in entry).map((field) => [field, entry[field]])
  );

const chunk = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  );

/**
 * Tells if a relation filter only uses the identity of the related entries (e.g. a plain id,
 * `{ documentId: 'abc' }` or `{ $null: true }`), which the user can see for every related entry.
 */
const filtersRelationIdentity = (filter: unknown): boolean => {
  if (Array.isArray(filter)) {
    return filter.every(filtersRelationIdentity);
  }

  if (!isPlainObject(filter)) {
    return true;
  }

  return Object.entries(filter).every(([key, operand]) => {
    if (RELATION_IDENTITY_FIELDS.has(key)) {
      return true;
    }

    if (LOGICAL_OPERATORS.has(key)) {
      return filtersRelationIdentity(operand);
    }

    // Other operators compare the relation itself (e.g. `{ $null: true }`)
    return isOperator(key) && !isOperatorOfType('group', key) && !isPlainObject(operand);
  });
};

/**
 * Tells if a filter path is under a `$not` operator.
 */
const isNegatedPath = (path: { raw?: string | null } | undefined) =>
  (path?.raw ?? '').split(/[.[\]]/).includes('$not');

/**
 * Removes the logical operators without operand, from the deepest ones up. Other operators are
 * kept: an empty operand changes their meaning (e.g. `$in: []` matches nothing).
 */
const removeEmptyLogicalOperators = (filters: unknown): unknown => {
  if (Array.isArray(filters)) {
    return filters
      .map(removeEmptyLogicalOperators)
      .filter((filter) => !(isPlainObject(filter) && isEmptyValue(filter)));
  }

  if (!isPlainObject(filters)) {
    return filters;
  }

  return Object.entries(filters).reduce<Record<string, unknown>>((result, [key, value]) => {
    if (!LOGICAL_OPERATORS.has(key)) {
      result[key] = value;
      return result;
    }

    const cleanedValue = removeEmptyLogicalOperators(value);

    if (!isEmptyValue(cleanedValue)) {
      result[key] = cleanedValue;
    }

    return result;
  }, {});
};

const replacePlaceholders = (value: unknown, replacements: Map<string, unknown>): unknown => {
  if (typeof value === 'string' && replacements.has(value)) {
    return replacements.get(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => replacePlaceholders(item, replacements));
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replacePlaceholders(item, replacements)])
    );
  }

  return value;
};

/**
 * Sanitizes the populated relations, the relation filters and the relation sorts of a model with
 * the user's read permissions on the related content types.
 *
 * @param getReadRules - Returns the read rules of a related content type
 */
export const createRelatedPermissions = ({
  strapi,
  model,
  getReadRules,
}: {
  strapi: Core.Strapi;
  model: UID.ContentType;
  getReadRules(uid: UID.ContentType): ReadRules;
}) => {
  // Read rules of the related content types, created when first needed
  const readRulesCache = new Map<UID.ContentType, ReadRules>();
  const getRelatedReadRules = (uid: UID.ContentType) => {
    const cached = readRulesCache.get(uid);

    if (cached) {
      return cached;
    }

    const readRules = getReadRules(uid);
    readRulesCache.set(uid, readRules);

    return readRules;
  };

  const getTraverseOptions = (uid: UID.Schema = model) => ({
    schema: strapi.getModel(uid),
    getModel: strapi.getModel.bind(strapi),
  });

  /**
   * The related content type whose permissions apply to the entries of a relation.
   * Only content types displayed in the content manager are returned, as only they have content
   * manager read permissions. The relations to admin users keep only their allowed fields (see the
   * admin permissions manager); the relations to other types are not sanitized here.
   */
  const getRelatedContentType = (
    attribute: { type: string; target?: unknown } | undefined,
    entry?: Entry
  ): UID.ContentType | undefined => {
    if (attribute?.type !== 'relation') {
      return undefined;
    }

    // The target comes from the schema, the type of a polymorphic entry from the database
    const uid = typeof attribute.target === 'string' ? attribute.target : entry?.__type;
    const relatedModel = uid ? strapi.getModel(uid as UID.Schema) : undefined;

    const contentManagerOptions = relatedModel?.pluginOptions?.['content-manager'] as
      { visible?: unknown } | undefined;

    if (
      relatedModel?.modelType !== 'contentType' ||
      (contentManagerOptions?.visible ?? true) !== true
    ) {
      return undefined;
    }

    return relatedModel.uid;
  };

  /**
   * Loads the attributes the read conditions of a related content type use, for the related
   * entries of every document sanitized with this checker. The entries asked for in the same
   * tick (e.g. the relations of all the documents of a list page) are loaded with one query per
   * batch of ids.
   */
  const conditionsEntityLoaders = new Map<
    UID.ContentType,
    (id: unknown) => Promise<Entry | undefined>
  >();
  const getConditionsEntityLoader = (uid: UID.ContentType) => {
    const existingLoader = conditionsEntityLoaders.get(uid);

    if (existingLoader) {
      return existingLoader;
    }

    const cache = new Map<unknown, Promise<Entry | undefined>>();
    let pendingIds: Set<unknown> | undefined;
    let pendingBatch: Promise<Map<unknown, Entry>> | undefined;

    const loadBatch = async (ids: unknown[]) => {
      const { select, populate } = await getRelatedReadRules(uid).getConditionsQuery();
      const entities = new Map<unknown, Entry>();

      for (const idsBatch of chunk(ids, RELATED_ENTRIES_BATCH_SIZE)) {
        const results: Entry[] = await strapi.db.query(uid).findMany(
          strapi.get('query-params').transform(uid, {
            fields: select,
            filters: { id: { $in: idsBatch } },
            populate,
          })
        );

        results.forEach((result) => entities.set(result.id, result));
      }

      return entities;
    };

    const load = (id: unknown) => {
      const cached = cache.get(id);

      if (cached) {
        return cached;
      }

      if (!pendingIds || !pendingBatch) {
        const ids = new Set<unknown>();
        pendingIds = ids;
        pendingBatch = new Promise<void>((resolve) => {
          setImmediate(resolve);
        }).then(() => {
          pendingIds = undefined;
          pendingBatch = undefined;

          return loadBatch([...ids]);
        });
      }

      pendingIds.add(id);
      const entity = pendingBatch.then((entities) => entities.get(id));
      cache.set(id, entity);

      return entity;
    };

    conditionsEntityLoaders.set(uid, load);

    return load;
  };

  /**
   * Sanitizes the entries of a related content type with the user's read permissions on it.
   * An entry the user can't read only keeps the fields identifying it.
   */
  const sanitizeRelatedEntries = async (uid: UID.ContentType, entries: Entry[]) => {
    const readRules = getRelatedReadRules(uid);
    const pickBaseFields = (entry: Entry) => pick(entry, RELATED_ENTRY_BASE_FIELDS);
    // A readable entry keeps the fields identifying it too, as an entry the user can't read does
    const sanitizeReadableEntry = async (entry: Entry, conditionsEntity?: Entry) => ({
      ...pickBaseFields(entry),
      ...((await readRules.sanitizeFields(entry, conditionsEntity)) as Entry),
    });

    if (readRules.cannotRead()) {
      return entries.map(pickBaseFields);
    }

    if (!(await readRules.requiresEntity())) {
      return Promise.all(entries.map((entry) => sanitizeReadableEntry(entry)));
    }

    // The related entries don't hold the data the permission conditions (e.g. "is creator")
    // depend on, so it is loaded, then the rules are checked for each entry
    const loadConditionsEntity = getConditionsEntityLoader(uid);

    return Promise.all(
      entries.map(async (entry) => {
        const conditionsEntity =
          entry.id === undefined || entry.id === null
            ? undefined
            : await loadConditionsEntity(entry.id);

        if (!conditionsEntity || !readRules.canRead(conditionsEntity)) {
          return pickBaseFields(entry);
        }

        return sanitizeReadableEntry(entry, conditionsEntity);
      })
    );
  };

  const sanitizeEntityRelations = (entity: unknown) =>
    traverseEntity(
      async ({ key, value, attribute }, { set: setValue }) => {
        // Non visible relations (e.g. localizations) are sanitized too
        if (!attribute || !(Array.isArray(value) || (isPlainObject(value) && 'id' in value))) {
          return;
        }

        const entries = (Array.isArray(value) ? value : [value]) as Entry[];
        // Polymorphic relations can hold entries of several content types
        const uids = entries.map((entry) => getRelatedContentType(attribute, entry));
        const sanitizedEntries: unknown[] = [...entries];

        for (const uid of new Set(uids)) {
          if (uid) {
            const indexes = uids.flatMap((entryUid, index) => (entryUid === uid ? [index] : []));
            const sanitized = await sanitizeRelatedEntries(
              uid,
              indexes.map((index) => entries[index])
            );

            indexes.forEach((entryIndex, index) => {
              sanitizedEntries[entryIndex] = sanitized[index];
            });
          }
        }

        setValue(key, Array.isArray(value) ? sanitizedEntries : sanitizedEntries[0]);
      },
      getTraverseOptions(),
      entity as Record<string, unknown>
    );

  /**
   * Sanitizes the populated relations of an entity (or a list of entities) with the user's read
   * permissions on their content type. Relation counts are kept as they are.
   */
  const sanitizeRelations = async <T>(data: T | Promise<T>): Promise<T> => {
    const resolved = await data;

    if (Array.isArray(resolved)) {
      return Promise.all(resolved.map(sanitizeEntityRelations)) as Promise<T>;
    }

    return sanitizeEntityRelations(resolved) as Promise<T>;
  };

  /**
   * Sanitizes the filters of a relation to a content type with the user's read permissions on it.
   * Returns undefined when the filter is removed, and the filter as it is when the relation isn't
   * to a content type displayed in the content manager.
   *
   * With read rules that have conditions, a filter on the related entries is applied with each
   * rule that grants every field it uses, restricted to the entries the rule applies to. So a
   * filter only selects the related entries with values the user can read.
   */
  const sanitizeRelationFilter = async (
    uid: UID.ContentType,
    filter: unknown,
    negated: boolean
  ): Promise<unknown> => {
    // Filters on the relation itself (e.g. an id or `{ $null: true }`) reveal nothing the
    // related entries don't show
    if (filtersRelationIdentity(filter)) {
      return filter;
    }

    const readRules = getRelatedReadRules(uid);

    if (readRules.cannotRead()) {
      return undefined;
    }

    // Only the fields granted by at least one rule are kept
    const grantedFilter = await readRules.sanitizeFilters(filter);

    if (isEmptyValue(grantedFilter)) {
      return undefined;
    }

    if (!(await readRules.requiresEntity())) {
      return sanitizeFilters(uid, grantedFilter, negated);
    }

    const rules = await readRules.getRules();

    if (!rules) {
      return undefined;
    }

    // A rule applies the filter only when it grants every field of it: with the fields of
    // several rules, an entry could match although the user can't read some of its values
    const grantingRules: ReadRule[] = [];

    for (const rule of rules) {
      if (isDeepStrictEqual(await rule.sanitizeFilters(grantedFilter), grantedFilter)) {
        grantingRules.push(rule);
      }
    }

    // The rule without conditions applies to every entry, so the other rules add nothing
    if (grantingRules.some((rule) => isEmptyValue(rule.conditions))) {
      return sanitizeFilters(uid, grantedFilter, negated);
    }

    // Under `$not`, a condition on an empty column (e.g. an entry without creator) would make a
    // right and a wrong guess return different results, so the filter is removed
    if (negated || grantingRules.length === 0) {
      return undefined;
    }

    const sanitizedFilter = await sanitizeFilters(uid, grantedFilter, negated);

    if (isEmptyValue(sanitizedFilter)) {
      return undefined;
    }

    const ruleFilters = grantingRules.map((rule) => ({ $and: [sanitizedFilter, rule.conditions] }));

    return ruleFilters.length === 1 ? ruleFilters[0] : { $or: ruleFilters };
  };

  /**
   * Sanitizes the relation filters of filters on a content type, at any depth.
   */
  const sanitizeFilters = async (uid: UID.ContentType, filters: unknown, negated = false) => {
    // The placeholders are unique to this call, so a filter value sent by the user can't be
    // replaced by a relation filter
    const placeholderPrefix = `${PLACEHOLDER_PREFIX}${randomUUID()}_`;
    const replacements = new Map<string, unknown>();

    const sanitizedFilters = await traverse.traverseQueryFilters(
      async ({ key, value, attribute, path }, { set: setValue, remove }) => {
        const relatedUid = getRelatedContentType(attribute);

        if (!relatedUid) {
          return;
        }

        const sanitizedFilter = await sanitizeRelationFilter(
          relatedUid,
          value,
          negated || isNegatedPath(path)
        );

        if (isEmptyValue(sanitizedFilter)) {
          remove(key);
          return;
        }

        // The relation filter is already sanitized at every depth: a placeholder stops the
        // traversal from going through it again, which would change the read conditions
        const placeholder = `${placeholderPrefix}${replacements.size}`;
        replacements.set(placeholder, sanitizedFilter);
        setValue(key, placeholder);
      },
      getTraverseOptions(uid),
      filters
    );

    // Logical operators left without operand (e.g. `$not` of a removed relation filter) are
    // removed
    const cleanedFilters = removeEmptyLogicalOperators(sanitizedFilters);

    return replacePlaceholders(cleanedFilters, replacements);
  };

  /**
   * Sanitizes the relation sorts of a content type with the user's read permissions on the
   * related content types, at any depth. Rows can only be sorted on the related fields the user
   * can read on every related entry.
   */
  const sanitizeSort = (uid: UID.ContentType, sort: unknown): Promise<unknown> =>
    traverse.traverseQuerySort(
      async ({ key, value, attribute }, { set: setValue, remove }) => {
        const relatedUid = getRelatedContentType(attribute);

        if (!relatedUid) {
          return;
        }

        const readRules = getRelatedReadRules(relatedUid);
        const grantedSort = readRules.cannotRead()
          ? undefined
          : await readRules.sanitizeSort(value);
        // A relation sort left without field (e.g. its nested relation sort was removed) can't
        // be applied, so it is removed too
        const sanitizedSort = isEmptySort(grantedSort)
          ? undefined
          : await sanitizeSort(relatedUid, grantedSort);

        if (isEmptySort(sanitizedSort)) {
          remove(key);
          return;
        }

        setValue(key, sanitizedSort);
      },
      getTraverseOptions(uid),
      sort
    );

  /**
   * Sanitizes the relation filters and sorts of a query with the user's read permissions on the
   * related content types.
   */
  const sanitizeRelationQuery = async <T>(query: T | Promise<T>): Promise<T> => {
    const resolved = await query;
    const { filters, sort } = (resolved ?? {}) as { filters?: unknown; sort?: unknown };

    if (!filters && !sort) {
      return resolved;
    }

    const sanitizedQuery = { ...resolved } as Record<string, unknown>;

    if (filters) {
      // Array items are only given a path below an operator
      sanitizedQuery.filters = await sanitizeFilters(
        model,
        Array.isArray(filters) ? { $and: filters } : filters
      );
    }

    if (sort) {
      sanitizedQuery.sort = await sanitizeSort(model, sort);
    }

    return sanitizedQuery as T;
  };

  return { sanitizeRelations, sanitizeRelationQuery };
};
