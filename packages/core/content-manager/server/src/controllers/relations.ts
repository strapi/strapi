import { property, uniq, flow, isEmpty } from 'lodash';

import { isOperatorOfType, contentTypes, relations, errors } from '@strapi/utils';
import type { Core, Data, Modules, Schema, UID } from '@strapi/types';
import type { queryParams } from '@strapi/utils';

import { getService } from '../utils';
import { validateFindAvailable, validateFindExisting } from './validation/relations';
import { isListable } from '../services/utils/configuration/attributes';
import { indexByDocumentId } from './utils/document-status';
import {
  READ_ENTRY_BASE_FIELDS,
  sanitizeEntriesWithReadRules,
} from '../services/utils/read-entries';
import type { ReadRules } from '../services/utils/related-permissions';
import type { RelationsController } from '../types/controllers';

const { PUBLISHED_AT_ATTRIBUTE, UPDATED_AT_ATTRIBUTE } = contentTypes.constants;

interface RelationEntity {
  id: Data.ID;
  documentId: Modules.Documents.ID;
  updatedAt: string | Date;
  publishedAt?: string | Date;
  [key: string]: unknown;
}

/**
 * A filter matching no entry.
 */
const NO_ENTRY_FILTER = { id: { $in: [] } };

const isEmptyValue = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0);

const addFiltersClause = (params: any, filtersClause: any) => {
  params.filters = params.filters || {};
  params.filters.$and = params.filters.$and || [];
  params.filters.$and.push(filtersClause);
};

/**
 * Builds the filter of a search on the main field of the target. When the user's read rules on
 * the target have conditions, the main field is only searched on the entries of the rules that
 * grant it, so that the search doesn't match values the user can't read.
 */
const getSearchFilter = async (readRules: ReadRules, searchFilter: Record<string, unknown>) => {
  if (!(await readRules.requiresEntity())) {
    return searchFilter;
  }

  const rules = await readRules.getRules();

  if (!rules) {
    return NO_ENTRY_FILTER;
  }

  const ruleFilters: unknown[] = [];

  for (const rule of rules) {
    const ruleFilter = await rule.sanitizeFilters(searchFilter);

    if (!isEmptyValue(ruleFilter)) {
      ruleFilters.push(
        isEmptyValue(rule.conditions) ? ruleFilter : { $and: [ruleFilter, rule.conditions] }
      );
    }
  }

  if (ruleFilters.length === 0) {
    return NO_ENTRY_FILTER;
  }

  return ruleFilters.length === 1 ? ruleFilters[0] : { $or: ruleFilters };
};

/**
 * The main field to sort the available relations on, when the user can read it on every entry,
 * `documentId` otherwise.
 */
const getMainFieldSort = async (readRules: ReadRules, mainField: string) => {
  if (!(await readRules.requiresEntity())) {
    return mainField;
  }

  const sort = await readRules.sanitizeSort(mainField);

  return isEmptyValue(sort) ? 'documentId' : sort;
};

const sanitizeMainField = (model: any, mainField: any, userAbility: any) => {
  const permissionChecker = getService('permission-checker').create({
    userAbility,
    model: model.uid,
  });

  // Whether the main field can be displayed or not, regardless of permissions.
  const isMainFieldListable = isListable(model, mainField);
  // Whether the user has the permission to access the model's main field (using RBAC abilities)
  const canReadMainField = permissionChecker.can.read(null, mainField);

  if (!isMainFieldListable || !canReadMainField) {
    // Default to 'documentId' if the actual main field shouldn't be displayed
    return 'documentId';
  }

  // Edge cases

  // 1. Enforce 'name' as the main field for users and permissions' roles
  if (model.uid === 'plugin::users-permissions.role') {
    return 'name';
  }

  return mainField;
};

/**
 *
 * All relations sent to this function should have the same status or no status
 */
const addStatusToRelations = async (targetUid: UID.Schema, relations: RelationEntity[]) => {
  if (!contentTypes.hasDraftAndPublish(strapi.getModel(targetUid))) {
    return relations;
  }

  const documentMetadata = getService('document-metadata');

  if (!relations.length) {
    return relations;
  }

  const firstRelation = relations[0];

  const filters: any = {
    documentId: { $in: relations.map((r) => r.documentId) },
    // NOTE: find the "opposite" status
    publishedAt: firstRelation.publishedAt !== null ? { $null: true } : { $notNull: true },
  };

  const availableStatus = await strapi.db.query(targetUid).findMany({
    select: ['id', 'documentId', 'locale', 'updatedAt', 'createdAt', 'publishedAt'],
    filters,
  });

  const statusByDocumentId = indexByDocumentId(availableStatus);

  return relations.map((relation: RelationEntity) => {
    const candidates = statusByDocumentId.get(relation.documentId as string) || [];
    const availableStatuses = relation.locale
      ? candidates.filter((c) => c.locale === relation.locale)
      : candidates;

    return {
      ...relation,
      status: documentMetadata.getStatus(relation, availableStatuses),
    };
  });
};

const getPublishedAtClause = (status: string | undefined, uid: UID.Schema) => {
  const model = strapi.getModel(uid);

  /**
   * If dp is disabled, ignore the filter
   */
  if (!model || !contentTypes.hasDraftAndPublish(model)) {
    return {};
  }

  // Prioritize the draft status in case it's not provided
  return status === 'published' ? { $notNull: true } : { $null: true };
};

const validateLocale = (
  sourceUid: UID.Schema,
  targetUid: UID.ContentType,
  locale?: Core.IsStrict extends true ? string | null : string
) => {
  const sourceModel = strapi.getModel(sourceUid);
  const targetModel = strapi.getModel(targetUid);

  // Without a localization provider, neither side is localized
  const isSourceLocalized = strapi.localization.isLocalizedContentType(sourceModel);
  const isTargetLocalized = strapi.localization.isLocalizedContentType(targetModel);

  return {
    locale,
    isSourceLocalized,
    isTargetLocalized,
  };
};

const validateStatus = (
  sourceUid: UID.Schema,
  status?: Core.IsStrict extends true
    ? Modules.Documents.Params.PublicationStatus.Kind | null
    : Modules.Documents.Params.PublicationStatus.Kind
): {
  status: Core.IsStrict extends true
    ? Modules.Documents.Params.PublicationStatus.Kind | undefined
    : string | undefined;
} => {
  const sourceModel = strapi.getModel(sourceUid);

  const isDP = contentTypes.hasDraftAndPublish;
  const isSourceDP = isDP(sourceModel);

  // Default to draft if not set
  if (!isSourceDP && sourceModel.modelType === 'contentType') {
    return { status: undefined };
  }

  switch (status) {
    case 'published':
      return { status: 'published' };
    default:
      // Assign to draft if the status is not valid
      return { status: 'draft' };
  }
};

export default {
  async extractAndValidateRequestInfo(ctx, id?: Data.ID) {
    const { userAbility } = ctx.state;
    const { model, targetField } = ctx.params;

    const sourceSchema = strapi.getModel(model);
    if (!sourceSchema) {
      throw new errors.ValidationError(`The model ${model} doesn't exist`);
    }

    // Without strict types, the published `attribute` stays develop's `any`
    const attribute: Core.IsStrict extends true ? Schema.Attribute.AnyAttribute : any =
      sourceSchema.attributes[targetField];
    if (!attribute || attribute.type !== 'relation') {
      throw new errors.ValidationError(
        `The relational field ${targetField} doesn't exist on ${model}`
      );
    }

    // Morph-to relations (morphToOne, morphToMany) have no single target model. With strict types,
    // the `in` check narrows `attribute` to the relations that declare a target.
    if (!('target' in attribute) || attribute.target === undefined) {
      throw new errors.ValidationError(
        `The relational field ${targetField} on ${model} has no target model`
      );
    }

    const sourceUid = model;
    // A relation targets a content type; without strict types, as on develop, any model
    const targetUid: Core.IsStrict extends true ? UID.ContentType : any = attribute.target;

    const { locale, isSourceLocalized, isTargetLocalized } = validateLocale(
      sourceUid,
      targetUid,
      ctx.request?.query?.locale
    );
    const { status } = validateStatus(sourceUid, ctx.request?.query?.status);

    const permissionChecker = getService('permission-checker').create({
      userAbility,
      model,
    });

    const isComponent = sourceSchema.modelType === 'component';
    if (!isComponent) {
      if (permissionChecker.cannot.read(null, targetField)) {
        throw new errors.ForbiddenError();
      }
    }

    let entryId: string | number | null = null;

    if (id) {
      const where: Record<string, any> = {};

      if (!isComponent) {
        where.documentId = id;

        if (status) {
          where.publishedAt = getPublishedAtClause(status, sourceUid);
        }

        if (locale && isSourceLocalized) {
          where.locale = locale;
        }
      } else {
        // If the source is a component, we only need to filter by the
        // component's entity id
        where.id = id;
      }

      const permissionQuery = await permissionChecker.sanitizedQuery.read(ctx.query);
      const populate = await getService('populate-builder')(model)
        .populateFromQuery(permissionQuery)
        .build();

      const currentEntity = await strapi.db.query(model).findOne({
        where,
        populate,
      });

      // We need to check if the entity exists
      // and if the user has the permission to read it in this way
      // There may be multiple entities (publication states) under this
      // documentId + locale. We only need to check if one exists
      if (!currentEntity) {
        throw new errors.NotFoundError();
      }

      if (!isComponent) {
        if (permissionChecker.cannot.read(currentEntity, targetField)) {
          throw new errors.ForbiddenError();
        }
      }

      entryId = currentEntity.id;
    }

    const modelConfig = isComponent
      ? await getService('components').findConfiguration(sourceSchema)
      : await getService('content-types').findConfiguration(sourceSchema);

    const targetSchema = strapi.getModel(targetUid);

    const mainField = flow(
      property(`metadatas.${targetField}.edit.mainField`),
      (mainField) => mainField || 'id',
      (mainField) => sanitizeMainField(targetSchema, mainField, userAbility)
    )(modelConfig);

    const fieldsToSelect = [
      ...new Set([mainField, PUBLISHED_AT_ATTRIBUTE, UPDATED_AT_ATTRIBUTE, 'documentId']),
    ];

    if (isTargetLocalized) {
      fieldsToSelect.push('locale');
    }

    return {
      entryId,
      locale,
      status,
      attribute,
      fieldsToSelect,
      mainField,
      source: { schema: sourceSchema, isLocalized: isSourceLocalized },
      target: { schema: targetSchema, isLocalized: isTargetLocalized },
      sourceSchema,
      targetSchema,
      targetField,
    };
  },

  /**
   * Used to find new relations to add in a relational field.
   *
   * Component and document relations are dealt a bit differently (they don't have a document_id).
   */
  async findAvailable(ctx) {
    const { id } = ctx.request.query;

    await validateFindAvailable(ctx.request.query);

    const {
      locale,
      status,
      targetField,
      fieldsToSelect,
      mainField,
      source: {
        schema: { uid: sourceUid, modelType: sourceModelType },
        isLocalized: isSourceLocalized,
      },
      target: {
        schema: { uid: targetUid },
        isLocalized: isTargetLocalized,
      },
    } = await this.extractAndValidateRequestInfo(ctx, id);

    const {
      idsToOmit,
      idsToInclude,
      // `_q` is the public query parameter name; keep the alias grep-able.
      _q: search,
      // The relations are returned without their own relations: a populated relation would hold
      // fields of a content type the user may not read
      populate: _populate,
      ...query
    } = ctx.request.query;

    const permissionChecker = getService('permission-checker').create({
      userAbility: ctx.state.userAbility,
      model: targetUid,
    });

    if (permissionChecker.cannot.read()) {
      throw new errors.ForbiddenError();
    }

    const { readRules } = permissionChecker;

    // With read conditions, a client sort or filter is checked against the fields of every rule,
    // so it could order or match entries on values the user can only read on other entries: they
    // are ignored, and the entries are sorted on the main field (see `getMainFieldSort`)
    const { sort: _sort, filters: _filters, ...unconditionalQuery } = query;
    const clientQuery = (await readRules.requiresEntity()) ? unconditionalQuery : query;
    const permissionQuery = await permissionChecker.sanitizedQuery.read(clientQuery);

    const queryParams = {
      sort: await getMainFieldSort(readRules, mainField),
      // cannot select other fields as the user may not have the permissions
      fields: fieldsToSelect,
      ...permissionQuery,
    };

    // If no status is requested, we find all the draft relations and later update them
    // with the latest available status
    addFiltersClause(queryParams, {
      publishedAt: getPublishedAtClause(status, targetUid),
    });

    // We will only filter by locale if the target content type is localized
    const filterByLocale = isTargetLocalized && locale;
    if (filterByLocale) {
      addFiltersClause(queryParams, { locale });
    }

    if (id) {
      /**
       * Exclude the relations that are already related to the source
       *
       * We also optionally filter the target relations by the requested
       * status and locale if provided.
       */
      const subQuery = strapi.db.queryBuilder(sourceUid);

      // The alias refers to the DB table of the target content type model
      const alias = subQuery.getAlias();

      const where: Record<string, any> = {
        [`${alias}.id`]: { $notNull: true },
        [`${alias}.document_id`]: { $notNull: true },
      };

      /**
       * Content Types -> Specify document id
       * Components    -> Specify entity id (they don't have a document id)
       */
      if (sourceModelType === 'contentType') {
        where.document_id = id;

        const sourcePublishedAt = getPublishedAtClause(status, sourceUid);
        if (!isEmpty(sourcePublishedAt)) {
          where.published_at = sourcePublishedAt;
        }
      } else {
        where.id = id;
      }

      // Add the status and locale filters if they are provided
      const publishedAt = getPublishedAtClause(status, targetUid);
      if (!isEmpty(publishedAt)) {
        where[`${alias}.published_at`] = publishedAt;
      }

      // If target has localization we need to filter by locale
      if (isTargetLocalized && locale) {
        where[`${alias}.locale`] = locale;
      }

      if (isSourceLocalized && locale) {
        where.locale = locale;
      }

      /**
       * UI can provide a list of ids to omit,
       * those are the relations user set in the UI but has not persisted.
       * We don't want to include them in the available relations.
       */
      if ((idsToInclude?.length ?? 0) !== 0) {
        where[`${alias}.id`].$notIn = idsToInclude;
      }

      const knexSubQuery = subQuery
        .where(where)
        .join({ alias, targetField })
        .select(`${alias}.id`)
        .getKnexQuery();

      addFiltersClause(queryParams, {
        id: { $notIn: knexSubQuery },
      });
    }

    /**
     * Apply a filter to the mainField based on the search query and filter operator
     * searching should be allowed only on mainField for permission reasons
     */
    if (search) {
      const filter =
        typeof query._filter === 'string' && isOperatorOfType('where', query._filter)
          ? query._filter
          : '$containsi';
      addFiltersClause(
        queryParams,
        await getSearchFilter(readRules, { [mainField]: { [filter]: search } })
      );
    }

    if ((idsToOmit?.length ?? 0) > 0) {
      // If we have ids to omit, we should filter them out
      addFiltersClause(queryParams, {
        id: { $notIn: [...new Set(idsToOmit)] },
      });
    }

    const dbQuery = strapi.get('query-params').transform(targetUid, queryParams);

    const res = await strapi.db.query(targetUid).findPage(dbQuery);

    // The selected fields are the fields the user can read on some entries: only keep the fields
    // the user can read on each entry
    const results = await sanitizeEntriesWithReadRules({
      strapi,
      uid: targetUid,
      readRules,
      entries: res.results,
    });

    ctx.body = {
      ...res,
      results: await addStatusToRelations(targetUid, results as RelationEntity[]),
    };
  },

  async findExisting(ctx) {
    const { userAbility } = ctx.state;
    const { id } = ctx.params;

    const { page, pageSize } = await validateFindExisting(ctx.request.query);

    const {
      entryId,
      attribute,
      targetField,
      fieldsToSelect,
      status,
      source: { schema: sourceSchema },
      target: { schema: targetSchema },
    } = await this.extractAndValidateRequestInfo(ctx, id);

    const { uid: sourceUid } = sourceSchema;
    const { uid: targetUid } = targetSchema;

    const permissionChecker = getService('permission-checker').create({
      userAbility,
      model: targetUid,
    });
    const permissionQuery = await permissionChecker.sanitizeQuery({ fields: fieldsToSelect });
    const { select } = strapi.get('query-params').transform(targetUid, {
      // Sanitizing returns `unknown` values; it keeps a subset of the fields given above.
      fields: permissionQuery.fields as queryParams.Params['fields'],
    });
    const permittedFields: string[] = Array.isArray(select) ? select : [];

    /**
     * loadPages can not be used for single relations,
     * this unifies the loading regardless of it's type
     *
     * NOTE: Relations need to be loaded using any db.query method
     *       to ensure the proper ordering is applied
     */
    const dbQuery = strapi.db.query(sourceUid);
    const loadRelations = relations.isAnyToMany(attribute)
      ? (...args: Parameters<typeof dbQuery.loadPages>) => dbQuery.loadPages(...args)
      : (...args: Parameters<typeof dbQuery.load>) =>
          dbQuery
            .load(...args)
            // Ensure response is an array
            .then((res) => ({ results: res ? [res] : [], pagination: undefined }));

    const filters: {
      publishedAt?: Record<string, any>;
    } = {};

    if (sourceSchema?.options?.draftAndPublish || sourceSchema?.modelType === 'component') {
      if (targetSchema?.options?.draftAndPublish) {
        if (status === 'published') {
          filters.publishedAt = { $notNull: true };
        } else {
          filters.publishedAt = { $null: true };
        }
      }
    } else if (targetSchema?.options?.draftAndPublish) {
      // NOTE: we must return the drafts as some targets might not have a published version yet
      filters.publishedAt = { $null: true };
    }

    const res = await loadRelations({ id: entryId }, targetField, {
      select: uniq([...READ_ENTRY_BASE_FIELDS, ...permittedFields]),
      ordering: 'desc',
      page,
      pageSize,
      filters,
    });

    /**
     * The selected fields are the fields the user can read on some entries. Each relation only
     * keeps the fields the user can read on it, and the relations the user can't read (e.g.
     * entries created by other users) only keep their identifiers.
     */
    const results = await sanitizeEntriesWithReadRules({
      strapi,
      uid: targetUid,
      readRules: permissionChecker.readRules,
      entries: res.results,
    });

    ctx.body = {
      pagination: res.pagination || { page: 1, pageCount: 1, pageSize: 10, total: results.length },
      results: await addStatusToRelations(targetUid, results as RelationEntity[]),
    };
  },
} satisfies Core.Implements<RelationsController>;
