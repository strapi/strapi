import { curry, isEmpty, omit, pick } from 'lodash';

import {
  async,
  contentTypes as contentTypesUtils,
  validate,
  errors,
  createModelCache,
} from '@strapi/utils';

import type { Data, UID, Modules } from '@strapi/types';
import { wrapInTransaction, wrapWriteInTransaction, type RepositoryFactoryMethod } from './common';
import * as DP from './draft-and-publish';
import * as i18n from './internationalization';
import { copyNonLocalizedFields } from './internationalization';
import * as components from './components';

import { createEntriesService } from './entries';
import { ALLOWED_DOCUMENT_ROOT_PARAM_KEYS, isParamEmpty, pickSelectionParams } from './params';
import { createDocumentId } from '../../utils/transform-content-types-to-models';
import { getDeepPopulate } from './utils/populate';
import { transformParamsToQuery } from './transform/query';
import { transformParamsDocumentId } from './transform/id-transform';
import { createEventManager } from './events';
import * as unidirectionalRelations from './utils/unidirectional-relations';
import * as bidirectionalRelations from './utils/bidirectional-relations';
import * as selfReferentialRelations from './utils/self-referential-relations';
import * as copiedSelfRelations from './utils/copied-self-relations';
import * as inverseMorphRelations from './utils/inverse-morph-relations';
import entityValidator from '../entity-validator';
import { addFirstPublishedAtToDraft, filterDataFirstPublishedAt } from './first-published-at';
import { runParallelWithOrderedErrors } from './utils/ordered-parallel';
import { mapSequentially } from './utils/sequential-map';
import { createStrapiUnavailableError, isStrapiUnavailableError } from './middlewares/errors';
import {
  applyDeferredCloneRelationCopies,
  applyPostCloneRelationUpdates,
  prepareCloneData,
} from './utils/clone-relations';

const { validators } = validate;

// we have to typecast to reconcile the differences between validator and database getModel
const getModel = ((schema: UID.Schema) => strapi.getModel(schema)) as (schema: string) => any;

// config.api.documents.strictParams: false/undefined (pass through), true (throw on invalid)

// BCP 47–style locale format: 2–3 letter language code (any case), optional subtags (-XX or -XXX...), max 35 chars
const LOCALE_FORMAT = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
const MAX_LOCALE_LENGTH = 35;

/**
 * Publication actions look up every row matching `documentId`. An empty value would match
 * all rows whose document_id is NULL (or '') — rows left behind by a past bug — and
 * publish/discard them as if they were a single document, so reject it outright.
 */
const assertDocumentIdProvided = (documentId: unknown, action: string) => {
  if (isParamEmpty(documentId)) {
    throw new errors.ValidationError(`Cannot ${action} a document without a documentId`);
  }
};

/**
 * A clone stops at the first copy that fails: its error names that copy's locale.
 */
const withFailingLocale =
  <T>(cloneEntry: (entry: Record<string, unknown>) => Promise<T>) =>
  async (entry: Record<string, unknown>): Promise<T> => {
    try {
      return await cloneEntry(entry);
    } catch (error) {
      if (error instanceof errors.ApplicationError && typeof entry.locale === 'string') {
        error.details = { ...(error.details as object), locale: entry.locale };
      }

      throw error;
    }
  };

/**
 * Reads the content type from `global.strapi`. A repository is created on the first
 * `strapi.documents(uid)` call for a uid, before any document middleware runs, so this call
 * explains a missing Strapi itself.
 */
const getContentType = (uid: UID.ContentType) => {
  try {
    return strapi.contentType(uid);
  } catch (error) {
    if (isStrapiUnavailableError(error) === true) {
      throw createStrapiUnavailableError(`strapi.documents('${uid}')`, error);
    }

    throw error;
  }
};

export const createContentTypeRepository: RepositoryFactoryMethod = (
  uid,
  validator = entityValidator
) => {
  const contentType = getContentType(uid);
  const hasDraftAndPublish = contentTypesUtils.hasDraftAndPublish(contentType);

  // Define the validations that should be performed
  const sortValidations = ['nonAttributesOperators', 'dynamicZones', 'morphRelations'];
  const fieldValidations = ['scalarAttributes'];
  const filtersValidations = ['nonAttributesOperators', 'dynamicZones', 'morphRelations'];
  const populateValidations = {
    sort: sortValidations,
    fields: fieldValidations,
    filters: filtersValidations,
    populate: ['nonAttributesOperators'],
  };

  /**
   * Checks status parameter. When strict is true, throws on invalid status.
   * Valid values are 'published' and 'draft'; for types without D&P they are currently ignored but may throw in the future
   */
  const checkStatus = (
    params: Record<string, unknown>,
    strict: boolean
  ): Record<string, unknown> => {
    if (!strict) {
      return params;
    }

    if (isParamEmpty(params.status)) {
      delete params.status;
      return params;
    }

    if (params.status !== 'published' && params.status !== 'draft') {
      throw new errors.ValidationError(
        `Invalid parameter at 'status'. Expected 'published' or 'draft', received: ${params.status}`
      );
    }

    return params;
  };

  /**
   * Checks locale parameter. When strict is true, throws on invalid locale value.
   * Accepts only: string (single locale or '*'), array of locale strings (e.g. bulk publish),
   * empty string, null, or undefined (removed but allowed)
   */
  const checkLocale = (
    params: Record<string, unknown>,
    strict: boolean
  ): Record<string, unknown> => {
    if (!strict) {
      return params;
    }

    if (isParamEmpty(params.locale)) {
      delete params.locale;
      return params;
    }

    // Reject objects (we only accept string, array of strings, empty string, null, undefined)
    if (typeof params.locale === 'object' && !Array.isArray(params.locale)) {
      throw new errors.ValidationError(
        `Invalid parameter at 'locale'. Expected a string, array of strings, empty string, null, or undefined; received: object`,
        { received: params.locale }
      );
    }

    const validateAndNormalizeOne = (value: unknown, path: string): string => {
      if (typeof value !== 'string') {
        throw new errors.ValidationError(
          `Invalid parameter at '${path}'. Expected a string, received: ${typeof value}`,
          { received: value }
        );
      }
      if (value === '*') return value;
      const isEmpty = value.length === 0;
      const tooLong = value.length > MAX_LOCALE_LENGTH;
      const invalidFormat = !LOCALE_FORMAT.test(value);
      if (isEmpty || tooLong || invalidFormat) {
        let reason: string;
        if (isEmpty) {
          reason = 'Locale cannot be empty';
        } else if (tooLong) {
          reason = `Locale exceeds maximum length of ${MAX_LOCALE_LENGTH} characters`;
        } else {
          reason = 'Locale must be a valid BCP 47 format (e.g. en, en-US, zh-Hans)';
        }
        throw new errors.ValidationError(`Invalid parameter at '${path}'. ${reason}.`);
      }
      return value;
    };

    if (Array.isArray(params.locale)) {
      const filtered = (params.locale as unknown[]).filter(
        (item): item is string => typeof item === 'string' && !isParamEmpty(item)
      );
      if (filtered.length === 0) {
        delete params.locale;
        return params;
      }
      params.locale = filtered.map((item, i) => validateAndNormalizeOne(item, `locale[${i}]`));
      return params;
    }

    params.locale = validateAndNormalizeOne(params.locale, 'locale');
    return params;
  };

  /**
   * Pagination param parsing (used only when strict).
   * Contract: empty (null/undefined/'') → undefined (omit from result).
   *           present but invalid → throw ValidationError.
   *           present and valid → return normalized value.
   */
  const parsePaginationInt = (
    name: string,
    value: unknown,
    strict: boolean,
    spec: { min: number; allowMinusOne?: boolean }
  ): number | undefined => {
    if (isParamEmpty(value)) return undefined;
    const num = Number(value);
    const valid =
      Number.isInteger(num) && (num >= spec.min || (spec.allowMinusOne === true && num === -1));
    if (!valid && strict) {
      const expected = spec.allowMinusOne
        ? `integer >= ${spec.min} or -1`
        : `integer >= ${spec.min}`;
      throw new errors.ValidationError(
        `Invalid parameter at '${name}'. Expected ${expected}, received: ${value}`
      );
    }
    return valid ? num : undefined;
  };

  const parseWithCount = (value: unknown): boolean | undefined => {
    if (isParamEmpty(value)) return undefined;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string' && (value === 'true' || value === 'false'))
      return value === 'true';
    throw new errors.ValidationError(
      `Invalid parameter at 'withCount'. Expected a boolean, received: ${typeof value}`
    );
  };

  const PAGINATION_KEYS = ['page', 'pageSize', 'start', 'limit', 'withCount'] as const;

  /**
   * When strict: empty → omit, invalid → throw, valid → include.
   * When not strict: return params unchanged.
   */
  const checkPagination = (
    params: Record<string, unknown>,
    strict: boolean
  ): Record<string, unknown> => {
    if (!strict) return params;

    const hasPage = !isParamEmpty(params.page) || !isParamEmpty(params.pageSize);
    const hasOffset = !isParamEmpty(params.start) || !isParamEmpty(params.limit);
    if (hasPage && hasOffset) {
      throw new errors.ValidationError(
        'Invalid pagination parameters. Cannot use both page-based (page, pageSize) and offset-based (start, limit) pagination in the same query.'
      );
    }

    const page = parsePaginationInt('page', params.page, strict, { min: 1 });
    const pageSize = parsePaginationInt('pageSize', params.pageSize, strict, { min: 1 });
    const start = parsePaginationInt('start', params.start, strict, { min: 0 });
    const limit = parsePaginationInt('limit', params.limit, strict, {
      min: 1,
      allowMinusOne: true,
    });
    const withCount = parseWithCount(params.withCount);

    const result = { ...omit(params, PAGINATION_KEYS) };
    if (page !== undefined) result.page = page;
    if (pageSize !== undefined) result.pageSize = pageSize;
    if (start !== undefined) result.start = start;
    if (limit !== undefined) result.limit = limit;
    if (withCount !== undefined) result.withCount = withCount;
    return result;
  };

  /**
   * When strict is true, strip to allowed root-level keys so only those reach the query.
   * Extra params (e.g. from content API addQueryParams) are allowed in so middlewares see them,
   * but are stripped here before the query pipeline; they never affect the document query.
   */
  const checkUnrecognizedRootParams = (
    params: Record<string, unknown>,
    strict: boolean
  ): Record<string, unknown> => {
    if (!strict) {
      return params;
    }

    return pick(params, ALLOWED_DOCUMENT_ROOT_PARAM_KEYS as unknown as string[]) as Record<
      string,
      unknown
    >;
  };

  const validateParams = async (
    params: Modules.Documents.Params.All
  ): Promise<Modules.Documents.Params.All> => {
    // Cache model lookups for this request to avoid repeating the same work
    const modelCache = createModelCache(getModel);

    const ctx = { schema: contentType, getModel: modelCache.getModel };

    // Only validate what is actually provided
    const validations: Promise<unknown>[] = [];

    if (params.filters && !isEmpty(params.filters)) {
      validations.push(validators.validateFilters(ctx, params.filters, filtersValidations));
    }

    if (params.sort && !isEmpty(params.sort)) {
      validations.push(validators.validateSort(ctx, params.sort, sortValidations));
    }

    if (params.fields && !isEmpty(params.fields)) {
      validations.push(validators.validateFields(ctx, params.fields, fieldValidations));
    }

    if (params.populate && !isEmpty(params.populate)) {
      validations.push(validators.validatePopulate(ctx, params.populate, populateValidations));
    }

    // Run validations together but keep the same error order as before
    await runParallelWithOrderedErrors(validations);

    // Clean up cache after validation
    modelCache.clear();

    // Strip lookup from params, it's only used internally
    if (params.lookup) {
      throw new errors.ValidationError("Invalid params: 'lookup'");
    }

    // Validate status, locale, and pagination based on config
    // config.api.documents.strictParams: false/undefined (pass through), true (throw on invalid)
    const rawStrictParams: unknown = strapi.config.get('api.documents.strictParams', undefined);

    if (rawStrictParams !== undefined && rawStrictParams !== false && rawStrictParams !== true) {
      throw new errors.ValidationError(
        `Invalid config.api.documents.strictParams value: "${rawStrictParams}". Expected boolean (true or false).`
      );
    }

    const strict = rawStrictParams === true;

    let processedParams: Record<string, unknown>;
    if (strict) {
      processedParams = checkUnrecognizedRootParams(params as Record<string, unknown>, strict);
      processedParams = checkStatus(processedParams, strict);
      processedParams = checkLocale(processedParams, strict);
      processedParams = checkPagination(processedParams, strict);
    } else {
      processedParams = params as Record<string, unknown>;
    }

    return processedParams as Modules.Documents.Params.All;
  };

  const entries = createEntriesService(uid, validator);

  const eventManager = createEventManager(strapi, uid);
  const emitEvent = curry(eventManager.emitEvent);

  async function findMany(params = {} as any) {
    const query = await async.pipe(
      validateParams,
      DP.defaultToDraft,
      DP.statusToLookup(contentType),

      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType),
      transformParamsDocumentId(uid),
      transformParamsToQuery(uid)
    )(params || {});

    return await strapi.db.query(uid).findMany(query);
  }

  async function findFirst(params = {} as any) {
    const query = await async.pipe(
      validateParams,
      DP.defaultToDraft,
      DP.statusToLookup(contentType),

      i18n.defaultLocale(contentType),
      i18n.localeToLookup(contentType),
      transformParamsDocumentId(uid),
      transformParamsToQuery(uid)
    )(params);

    return await strapi.db.query(uid).findOne(query);
  }

  // TODO: do we really want to add filters on the findOne now that we have findFirst ?
  async function findOne(opts = {} as any) {
    const { documentId, ...params } = opts;

    const query = await async.pipe(
      validateParams,
      DP.defaultToDraft,
      DP.statusToLookup(contentType),

      i18n.defaultLocale(contentType),
      i18n.localeToLookup(contentType),
      transformParamsDocumentId(uid),
      transformParamsToQuery(uid),
      (query) => ({ ...query, where: { ...query.where, documentId } })
    )(params);

    return await strapi.db.query(uid).findOne(query);
  }

  async function deleteDocument(opts = {} as any) {
    const { documentId, ...params } = opts;

    const lookupQuery = await async.pipe(
      validateParams,
      (value) => omit(value, 'status'),
      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType),
      transformParamsToQuery(uid),
      (query) => ({ ...query, where: { ...query.where, documentId } })
    )(params);

    const selectionQuery = await async.pipe(
      validateParams,
      (value) => omit(value, 'status'),
      pickSelectionParams,
      transformParamsToQuery(uid)
    )(params);

    if (hasDraftAndPublish && params.status === 'draft') {
      throw new errors.ValidationError('Cannot delete only the draft of a document.');
    }

    const entriesToDelete = await strapi.db.query(uid).findMany(lookupQuery);

    // Each delete loads and removes components, so they cannot share this
    // transaction's connection concurrently.
    const deletedEntries = [];
    for (const entryToDelete of entriesToDelete) {
      deletedEntries.push(await entries.delete(entryToDelete.id, selectionQuery));
    }

    entriesToDelete.forEach(emitEvent('entry.delete'));

    return { documentId, entries: deletedEntries };
  }

  async function create(opts = {} as any) {
    const { documentId: _documentId, ...params } = opts;

    const queryParams = await async.pipe(
      validateParams,
      DP.filterDataPublishedAt,
      DP.setStatusToDraft(contentType),
      DP.statusToData(contentType),
      i18n.defaultLocale(contentType),
      i18n.localeToData(contentType)
    )(params);

    const doc = await entries.create(queryParams);

    emitEvent('entry.create', doc);

    if (hasDraftAndPublish && params.status === 'published') {
      return await publish({
        ...params,
        documentId: doc.documentId,
      }).then((doc) => doc.entries[0]);
    }

    return doc;
  }

  async function clone(opts = {} as any) {
    const { documentId, ...params } = opts;

    const queryParams = await async.pipe(
      validateParams,
      DP.filterDataPublishedAt,
      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType)
    )(params);

    // Get deep populate
    const entriesToClone = await strapi.db.query(uid).findMany({
      where: {
        ...queryParams?.lookup,
        documentId,
        // DP Enabled: Clone drafts
        // DP Disabled: Clone only the existing version (published)
        publishedAt: { $null: hasDraftAndPublish },
      },
      populate: getDeepPopulate(uid, { relationalFields: ['id'] }),
    });

    const newDocumentId = createDocumentId();

    // One at a time: each copy's queries run on this transaction's connection
    const clonedEntries = await mapSequentially(
      entriesToClone,
      withFailingLocale(async (entryToClone: Record<string, unknown>) => {
        const sourceEntryId = entryToClone.id as number;
        const originalData = omit(entryToClone, ['id', 'createdAt', 'updatedAt']) as Record<
          string,
          unknown
        >;
        const { data, deferredCopies, postCloneUpdates } = await prepareCloneData(
          originalData,
          queryParams.data,
          contentType,
          (modelUid) => strapi.getModel(modelUid as UID.Schema)
        );
        const dataWithDocumentId = { ...data, documentId: newDocumentId };
        const doc = await entries.create({
          ...queryParams,
          // Each copy checks uniqueness within its own locale, not the whole requested list
          locale: entryToClone.locale ?? queryParams.locale,
          data: dataWithDocumentId,
          status: 'draft',
        });

        const needsRelationFollowUp = deferredCopies.length > 0 || postCloneUpdates.length > 0;

        const selectionQuery = transformParamsToQuery(
          uid,
          pickSelectionParams({ ...queryParams, status: 'draft' }) as any
        );

        const clonedEntry = needsRelationFollowUp
          ? await strapi.db.query(uid).findOne({
              ...selectionQuery,
              where: { id: doc.id },
              populate: getDeepPopulate(uid, { relationalFields: ['id'] }),
            })
          : doc;

        if (clonedEntry) {
          await applyDeferredCloneRelationCopies(
            strapi,
            uid,
            sourceEntryId,
            doc.id,
            originalData,
            clonedEntry as Record<string, unknown>,
            deferredCopies
          );

          await applyPostCloneRelationUpdates(
            strapi,
            uid,
            sourceEntryId,
            doc.id,
            {
              ...(clonedEntry as Record<string, unknown>),
              documentId: doc.documentId,
              locale: entryToClone.locale ?? queryParams.locale ?? queryParams.data?.locale,
            },
            originalData,
            postCloneUpdates
          );
        }

        if (!needsRelationFollowUp) {
          return doc;
        }

        return await strapi.db.query(uid).findOne({ ...selectionQuery, where: { id: doc.id } });
      })
    );

    clonedEntries.forEach(emitEvent('entry.create'));

    return { documentId: clonedEntries.at(0)?.documentId, entries: clonedEntries };
  }

  async function update(opts = {} as any) {
    const { documentId, ...params } = opts;

    const queryParams = await async.pipe(
      validateParams,
      DP.filterDataPublishedAt,
      filterDataFirstPublishedAt,
      DP.setStatusToDraft(contentType),
      DP.statusToLookup(contentType),
      DP.statusToData(contentType),
      // Default locale will be set if not provided
      i18n.defaultLocale(contentType),
      i18n.localeToLookup(contentType),
      i18n.localeToData(contentType)
    )(params);

    const { data: _data, ...restParams } = await transformParamsDocumentId(uid, queryParams || {});
    const query = transformParamsToQuery(uid, pickSelectionParams(restParams || {}) as any);

    // Validation
    // Find if document exists. Only its id is used: the caller's fields and populate apply to the
    // updated entry, so they are not loaded here.
    const entryToUpdate = await strapi.db.query(uid).findOne({
      select: ['id'],
      where: { ...queryParams?.lookup, ...query?.where, documentId },
    });

    let updatedDraft = null;
    if (entryToUpdate) {
      updatedDraft = await entries.update(entryToUpdate, queryParams);
      emitEvent('entry.update', updatedDraft);
    }

    if (!updatedDraft) {
      const documentExists = await strapi.db
        .query(contentType.uid)
        .findOne({ where: { documentId } });

      if (documentExists) {
        const mergedData = await copyNonLocalizedFields(
          contentType,
          documentId,
          {
            ...queryParams.data,
            documentId,
          },
          { status: 'draft', strategy: 'fill' }
        );

        const selfRelations = copiedSelfRelations.find(uid, documentId, mergedData);

        updatedDraft = await entries.create({
          ...queryParams,
          data: copiedSelfRelations.omit(mergedData, selfRelations),
        });

        if (selfRelations.length > 0) {
          await copiedSelfRelations.restore(uid, updatedDraft, mergedData, selfRelations, {
            locale: queryParams.locale,
            status: queryParams.status,
          });
          [updatedDraft] = await readBack([updatedDraft], queryParams, queryParams.status);
        }

        emitEvent('entry.create', updatedDraft);
      }
    }

    if (hasDraftAndPublish && updatedDraft && params.status === 'published') {
      return await publish({
        ...params,
        documentId,
      }).then((doc) => doc.entries[0]);
    }

    return updatedDraft;
  }

  async function count(params = {} as any) {
    const query = await async.pipe(
      validateParams,
      DP.defaultStatus(contentType),
      DP.statusToLookup(contentType),

      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType),
      transformParamsToQuery(uid)
    )(params);

    return await strapi.db.query(uid).count(query);
  }

  async function publish(opts = {} as any) {
    const { documentId, ...params } = opts;
    assertDocumentIdProvided(documentId, 'publish');

    const queryParams = await async.pipe(
      validateParams,
      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType)
    )(params);

    // Deep populate issues its own queries. Run these lookups one after another
    // so they stay on this transaction's single connection.
    const draftsToPublish = await strapi.db.query(uid).findMany({
      where: {
        ...queryParams?.lookup,
        documentId,
        publishedAt: null, // Ignore lookup
      },
      // Populate relations, media, compos and dz
      populate: getDeepPopulate(uid, { relationalFields: ['documentId', 'locale'] }),
    });
    const oldPublishedVersions = await strapi.db.query(uid).findMany({
      where: {
        ...queryParams?.lookup,
        documentId,
        publishedAt: { $ne: null },
      },
      select: ['id', 'locale'],
    });
    // All published locales of this document (not scoped to the publish lookup).
    // Used so a first publish of FR can inherit EN published shared fields.
    const publishedVersions = await strapi.db.query(uid).findMany({
      where: {
        documentId,
        publishedAt: { $ne: null },
      },
      select: ['locale'],
    });

    // Load any unidirectional relation targetting the old published entries
    const relationsToSync = await unidirectionalRelations.load(
      uid,
      {
        newVersions: draftsToPublish,
        oldVersions: oldPublishedVersions,
      },
      {
        filterRelationsToPropagate: components.createComponentRelationFilter(),
      }
    );

    const bidirectionalRelationsToSync = await bidirectionalRelations.load(uid, {
      newVersions: draftsToPublish,
      oldVersions: oldPublishedVersions,
    });

    const selfRelationsToSync = await selfReferentialRelations.load(
      uid,
      draftsToPublish,
      'published'
    );

    // Links the old published versions own through an inverse morphOne / morphMany of a
    // morphToOne. Deleting these versions below clears them, so they are re-pointed to the new
    // published versions once created.
    const inverseMorphLinks = await inverseMorphRelations.load(
      uid,
      oldPublishedVersions.map((entry: any) => entry.id)
    );

    // Delete old published versions. Each delete loads and removes components,
    // so they cannot share this transaction's connection concurrently.
    for (const entry of oldPublishedVersions) {
      await entries.delete(entry.id);
    }

    // Add firstPublishedAt to draft if it doesn't exist
    const updatedDraft: any[] = [];
    for (const draft of draftsToPublish) {
      updatedDraft.push(await addFirstPublishedAtToDraft(draft, entries.update, contentType));
    }

    // First publish of a locale must inherit shared fields from an existing
    // published sibling. Copying the draft would publish unpublished shared
    // edits and i18n sync would then overwrite every published locale.
    const publishedLocales = new Set(
      (publishedVersions as Array<{ locale?: string }>).map((entry) => entry.locale)
    );
    // Republishing a locale in the same call publishes its draft shared values,
    // and its old published row (an inheritance source) was deleted above.
    const republishesALocale = updatedDraft.some((draft: any) =>
      publishedLocales.has(draft.locale)
    );

    // Transform draft entry data and create published versions. One at a time:
    // each publish loads components on this transaction's connection.
    const publishedEntries: any[] = [];
    const entriesToPublish: any[] = [];
    let hasCopiedSelfRelations = false;
    for (const draft of updatedDraft) {
      const isFirstPublishForLocale = !publishedLocales.has(draft.locale);
      const hasPublishedSibling = [...publishedLocales].some((locale) => locale !== draft.locale);

      let entryToPublish = draft;
      let selfRelations: copiedSelfRelations.SelfRelation[] = [];
      if (
        hasDraftAndPublish &&
        isFirstPublishForLocale &&
        hasPublishedSibling &&
        !republishesALocale
      ) {
        entryToPublish = await copyNonLocalizedFields(contentType, documentId, draft, {
          status: 'published',
          strategy: 'replace',
        });
        // The self-relations of the draft's own components are handled by selfRelationsToSync
        selfRelations = copiedSelfRelations.find(
          uid,
          documentId,
          pick(entryToPublish, strapi.localization.getNonLocalizedAttributes(contentType))
        );
      }

      const publishedEntry: any = await entries.publish(entryToPublish, queryParams);
      entriesToPublish.push(entryToPublish);
      publishedEntries.push(publishedEntry);

      if (selfRelations.length > 0) {
        hasCopiedSelfRelations = true;
        await copiedSelfRelations.restore(uid, publishedEntry, entryToPublish, selfRelations, {
          locale: draft.locale,
          status: 'published',
          allowMissingId: true,
        });
      }
    }

    await inverseMorphRelations.sync(uid, documentId, oldPublishedVersions, inverseMorphLinks);

    // Sync unidirectional relations with the new published entries
    await unidirectionalRelations.sync(
      [...oldPublishedVersions, ...updatedDraft],
      publishedEntries,
      relationsToSync
    );

    await bidirectionalRelations.sync(
      [...oldPublishedVersions, ...updatedDraft],
      publishedEntries,
      bidirectionalRelationsToSync
    );

    // Map both old published IDs and updated draft IDs to the new published entries.
    await selfReferentialRelations.sync(
      [...oldPublishedVersions, ...updatedDraft],
      publishedEntries,
      selfRelationsToSync,
      { uid, copiedEntries: entriesToPublish }
    );

    // The published entries were read back on create (with the caller's fields and populate),
    // before the re-point and self-relation restore above: read them again so the response
    // lists the links they own
    const entriesToReturn =
      inverseMorphLinks.length > 0 || selfRelationsToSync.length > 0 || hasCopiedSelfRelations
        ? await readBack(publishedEntries, queryParams, 'published')
        : publishedEntries;

    entriesToReturn.forEach(emitEvent('entry.publish'));

    return { documentId, entries: entriesToReturn };
  }

  async function unpublish(opts = {} as any) {
    const { documentId, ...params } = opts;
    assertDocumentIdProvided(documentId, 'unpublish');

    const query = await async.pipe(
      validateParams,
      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType),
      transformParamsToQuery(uid),
      (query) => ({ ...query, where: { ...query.where, documentId, publishedAt: { $ne: null } } })
    )(params);

    // Delete all published versions. Component cleanup shares this connection.
    const versionsToDelete = await strapi.db.query(uid).findMany(query);
    for (const entry of versionsToDelete) {
      await entries.delete(entry.id);
    }

    versionsToDelete.forEach(emitEvent('entry.unpublish'));
    return { documentId, entries: versionsToDelete };
  }

  async function discardDraft(opts = {} as any) {
    const { documentId, ...params } = opts;
    assertDocumentIdProvided(documentId, 'discard the draft of');

    const queryParams = await async.pipe(
      validateParams,
      i18n.defaultLocale(contentType),
      i18n.multiLocaleToLookup(contentType)
    )(params);

    const versionsToDraft = await strapi.db.query(uid).findMany({
      where: {
        ...queryParams?.lookup,
        documentId,
        publishedAt: { $ne: null },
      },
      // Populate relations, media, compos and dz
      populate: getDeepPopulate(uid, { relationalFields: ['documentId', 'locale'] }),
    });
    const drafts = await strapi.db.query(uid).findMany({
      where: {
        ...queryParams?.lookup,
        documentId,
        publishedAt: null,
      },
      select: ['id', 'locale'],
    });

    // A draft without a published version has nothing to be restored from. Discarding it would
    // delete the document (or the locale) instead of resetting it, so refuse when no requested
    // locale has a published version, and keep the draft-only locales of a multi-locale call.
    const isLocalized = strapi.localization.isLocalizedContentType(contentType);

    if (versionsToDraft.length === 0 && drafts.length > 0) {
      const message = 'Cannot discard the draft: the document has no published version to restore';

      if (isLocalized === false) {
        throw new errors.ValidationError(message);
      }

      const locales: string[] = [...new Set<string>(drafts.map((draft) => draft.locale))].sort();
      throw new errors.ValidationError(`${message} in ${locales.join(', ')}`, { locales });
    }

    const publishedLocales = new Set(versionsToDraft.map((entry) => entry.locale));
    const oldDrafts =
      isLocalized === true ? drafts.filter((draft) => publishedLocales.has(draft.locale)) : drafts;

    // Load any unidirectional relation targeting the old drafts
    const relationsToSync = await unidirectionalRelations.load(
      uid,
      {
        newVersions: versionsToDraft,
        oldVersions: oldDrafts,
      },
      {
        filterRelationsToPropagate: components.createComponentRelationFilter(),
      }
    );

    const bidirectionalRelationsToSync = await bidirectionalRelations.load(uid, {
      newVersions: versionsToDraft,
      oldVersions: oldDrafts,
    });

    const selfRelationsToSync = await selfReferentialRelations.load(uid, versionsToDraft, 'draft');

    // Delete old drafts one at a time; component cleanup queries share this connection.
    for (const entry of oldDrafts) {
      await entries.delete(entry.id);
    }

    // Transform published entry data and create draft versions
    const draftEntries: any[] = [];
    for (const entry of versionsToDraft) {
      draftEntries.push(await entries.discardDraft(entry, queryParams));
    }

    // Sync unidirectional relations with the new draft entries
    await unidirectionalRelations.sync(
      [...oldDrafts, ...versionsToDraft],
      draftEntries,
      relationsToSync
    );

    await bidirectionalRelations.sync(
      [...oldDrafts, ...versionsToDraft],
      draftEntries,
      bidirectionalRelationsToSync
    );

    // Map both old draft IDs and published source IDs to the new draft entries.
    await selfReferentialRelations.sync(
      [...oldDrafts, ...versionsToDraft],
      draftEntries,
      selfRelationsToSync,
      { uid, copiedEntries: versionsToDraft }
    );

    const entriesToReturn =
      selfRelationsToSync.length > 0
        ? await readBack(draftEntries, queryParams, 'draft')
        : draftEntries;

    entriesToReturn.forEach(emitEvent('entry.draft-discard'));
    return { documentId, entries: entriesToReturn };
  }

  async function readBack(
    entriesToRead: Array<{ id: Data.ID }>,
    queryParams: object,
    status?: 'draft' | 'published'
  ): Promise<Modules.Documents.AnyDocument[]> {
    const selectionQuery = transformParamsToQuery(
      uid,
      pickSelectionParams({ ...queryParams, status }) as any
    );

    // One at a time: a populate issues its own queries on this transaction's connection
    const result: Modules.Documents.AnyDocument[] = [];
    for (const entry of entriesToRead) {
      result.push(
        await strapi.db.query(uid).findOne({ ...selectionQuery, where: { id: entry.id } })
      );
    }

    return result;
  }

  async function updateComponents(entry: any, data: any) {
    return await components.updateComponents(uid, entry, data);
  }

  function omitComponentData(data: any) {
    return components.omitComponentData(contentType, data);
  }

  return {
    findMany: wrapInTransaction(findMany),
    findFirst: wrapInTransaction(findFirst),
    findOne: wrapInTransaction(findOne),
    delete: wrapWriteInTransaction(deleteDocument),
    create: wrapWriteInTransaction(create),
    clone: wrapWriteInTransaction(clone),
    update: wrapWriteInTransaction(update),
    count: wrapInTransaction(count),
    publish: hasDraftAndPublish ? wrapWriteInTransaction(publish) : (undefined as any),
    unpublish: hasDraftAndPublish ? wrapWriteInTransaction(unpublish) : (undefined as any),
    discardDraft: hasDraftAndPublish ? wrapWriteInTransaction(discardDraft) : (undefined as any),

    updateComponents,
    omitComponentData,
  };
};
