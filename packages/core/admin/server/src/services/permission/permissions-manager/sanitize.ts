import { omit, pick, defaults, isEmpty, intersection, get, isObject, cloneDeep } from 'lodash';
import { subject as asSubject } from '@casl/ability';

import type { Core, UID } from '@strapi/types';

import {
  contentTypes,
  traverseEntity,
  sanitize,
  async,
  traverse,
  createModelCache,
  isOperator,
} from '@strapi/utils';
import { createPermissionFieldsCache } from './permission-fields';
import { ADMIN_USER_ALLOWED_FIELDS } from '../../../domain/user';
import type { PermissionsManagerSanitizers } from '../../../types';

const {
  visitors: { removePassword, expandWildcardPopulate },
} = sanitize;

const {
  constants,
  isScalarAttribute,
  getNonVisibleAttributes,
  getNonWritableAttributes,
  getWritableAttributes,
} = contentTypes;
const {
  ID_ATTRIBUTE,
  DOC_ID_ATTRIBUTE,
  CREATED_AT_ATTRIBUTE,
  UPDATED_AT_ATTRIBUTE,
  PUBLISHED_AT_ATTRIBUTE,
  CREATED_BY_ATTRIBUTE,
  UPDATED_BY_ATTRIBUTE,
} = constants;

const removeNilFields = (value: unknown) =>
  Array.isArray(value) ? value.filter((field) => field !== null && field !== undefined) : value;

// The fields traversal only walks an array made of strings, so drop any other entry first.
const keepStringFields = (value: unknown) =>
  Array.isArray(value) ? value.filter((field) => typeof field === 'string') : value;

const COMPONENT_FIELDS = ['__component'];
const RAW_DATABASE_QUERY_KEYS = ['where', 'data', 'select', 'orderBy', 'offset', 'groupBy'];
const STATIC_FIELDS = [ID_ATTRIBUTE, DOC_ID_ATTRIBUTE];

/**
 * With strict types, one wrapped sanitizer serves the three sanitizers of the contract, and the
 * factory's result gives each its own signature. Without, as on develop.
 */
type WrappedSanitize = Core.IsStrict extends true
  ? PermissionsManagerSanitizers['sanitizeOutput'] & PermissionsManagerSanitizers['sanitizeQuery']
  : <T>(data: T, options?: any) => Promise<T>;

/** With strict types, the sanitizers of the contract. Without, as on develop. */
type SanitizeHelpers = Core.IsStrict extends true
  ? PermissionsManagerSanitizers
  : {
      sanitizeOutput: <T>(data: T, options?: any) => Promise<T>;
      sanitizeInput: <T>(data: T, options?: any) => Promise<T>;
      sanitizeQuery: (query: unknown, options?: any) => Promise<unknown>;
    };

export default ({ action, ability, model }: any): SanitizeHelpers => {
  const schema = strapi.getModel(model);

  const { removeDisallowedFields } = sanitize.visitors;

  // Create request-scoped model cache to avoid redundant getModel() calls
  const modelCache = createModelCache(strapi.getModel.bind(strapi));

  const ctx = {
    schema,
    getModel: modelCache.getModel,
  };

  const createSanitizeQuery = (options = {} as any) => {
    const { fields } = options;

    // TODO: sanitize relations to admin users in all sanitizers
    const permittedFields = fields.shouldIncludeAll ? null : getQueryFields(fields.permitted);

    const createSanitizeFilters = (ctx: any) =>
      async.pipe(
        traverse.traverseQueryFilters(removeNonOperatorKeys, ctx),
        traverse.traverseQueryFilters(removeDisallowedFields(permittedFields), ctx),
        traverse.traverseQueryFilters(omitDisallowedAdminUserFields, ctx),
        traverse.traverseQueryFilters(omitHiddenFields, ctx),
        traverse.traverseQueryFilters(removePassword, ctx),
        traverse.traverseQueryFilters(({ key, value }, { remove }) => {
          if (isObject(value) && isEmpty(value)) {
            remove(key);
          }
        }, ctx)
      );

    const createSanitizeSort = (ctx: any) =>
      async.pipe(
        traverse.traverseQuerySort(removeDisallowedFields(permittedFields), ctx),
        traverse.traverseQuerySort(omitDisallowedAdminUserFields, ctx),
        traverse.traverseQuerySort(omitHiddenFields, ctx),
        traverse.traverseQuerySort(removePassword, ctx),
        traverse.traverseQuerySort(({ key, attribute, value }, { remove }) => {
          if (!isScalarAttribute(attribute) && isEmpty(value)) {
            remove(key);
          }
        }, ctx)
      );

    // A removed field leaves an `undefined` hole in the fields array, which the query
    // conversion rejects. Drop the holes after each step, as the content API sanitizer does.
    const createSanitizeFields = (ctx: any) =>
      async.pipe(
        keepStringFields,
        traverse.traverseQueryFields(removeDisallowedFields(permittedFields), ctx),
        removeNilFields,
        traverse.traverseQueryFields(omitHiddenFields, ctx),
        removeNilFields,
        traverse.traverseQueryFields(removePassword, ctx),
        removeNilFields
      );

    const sanitizeFilters = createSanitizeFilters(ctx);
    const sanitizeSort = createSanitizeSort(ctx);
    const sanitizeFields = createSanitizeFields(ctx);

    /** Sanitize nested filters, sort, and fields inside populate, and drop raw database keys. */
    const sanitizeNestedPopulate = async (
      { key, value, schema, attribute, getModel }: any,
      { set, remove }: any
    ) => {
      if (attribute) {
        return;
      }

      // Same rule as the root of the query: a nested populate reaches the database as is when a
      // caller spreads the sanitized query into `strapi.db.query`.
      if (RAW_DATABASE_QUERY_KEYS.includes(key)) {
        remove(key);
        return;
      }

      const nestedCtx = { schema, getModel };

      if (key === 'sort') {
        const sanitizedSort = await createSanitizeSort(nestedCtx)(value);
        set(key, sanitizedSort);
      }

      if (key === 'filters') {
        const sanitizedFilters = await createSanitizeFilters(nestedCtx)(value);
        set(key, sanitizedFilters);
      }

      if (key === 'fields') {
        const sanitizedFields = await createSanitizeFields(nestedCtx)(value);
        set(key, sanitizedFields);
      }
    };

    const sanitizePopulate = async.pipe(
      traverse.traverseQueryPopulate(expandWildcardPopulate, ctx),
      traverse.traverseQueryPopulate(removeDisallowedFields(permittedFields), ctx),
      traverse.traverseQueryPopulate(omitDisallowedAdminUserFields, ctx),
      traverse.traverseQueryPopulate(omitHiddenFields, ctx),
      traverse.traverseQueryPopulate(removePassword, ctx),
      traverse.traverseQueryPopulate(sanitizeNestedPopulate, ctx)
    );

    return async (query: any) => {
      // Raw database keys never come from the client: callers spread the sanitized query into
      // database calls, where `where` / `orderBy` / `select` / `groupBy` would skip the RBAC
      // sanitization of filters, sort and fields, and `data` would reach a write. They are dropped
      // here at the root and by `sanitizeNestedPopulate` inside `populate`. This does not make
      // `filters` safe for a database call on another model: `filters` is sanitized against this
      // model only, so build such calls from explicit params.
      const sanitizedQuery: any = omit(cloneDeep(query), RAW_DATABASE_QUERY_KEYS);

      const [sanitizedFilters, sanitizedSort, sanitizedPopulate, sanitizedFields] =
        await Promise.all([
          query.filters ? sanitizeFilters(query.filters) : undefined,
          query.sort ? sanitizeSort(query.sort) : undefined,
          query.populate ? sanitizePopulate(query.populate) : undefined,
          query.fields ? sanitizeFields(query.fields) : undefined,
        ]);

      // A value the sanitizer removed entirely (e.g. the string sort `secret:asc` on a field the
      // user can't read) is undefined: the key is then removed, not left with the raw value
      const sanitizedValues = {
        filters: sanitizedFilters,
        sort: sanitizedSort,
        populate: sanitizedPopulate,
        fields: sanitizedFields,
      };

      Object.entries(sanitizedValues).forEach(([key, sanitizedValue]) => {
        if (!query[key]) {
          return;
        }

        if (sanitizedValue === undefined) {
          delete sanitizedQuery[key];
        } else {
          sanitizedQuery[key] = sanitizedValue;
        }
      });

      return sanitizedQuery;
    };
  };

  const createSanitizeOutput = (options = {} as any) => {
    const { fields } = options;

    const permittedFields = fields.shouldIncludeAll ? null : getOutputFields(fields.permitted);

    return async.pipe(
      // Remove fields hidden from the admin
      traverseEntity(omitHiddenFields, ctx),
      // Remove unallowed fields from admin::user relations
      traverseEntity(pickAllowedAdminUserFields, ctx),
      // Remove not allowed fields (RBAC)
      traverseEntity(removeDisallowedFields(permittedFields), ctx),
      // Remove all fields of type 'password'
      sanitize.sanitizers.sanitizePasswords({
        schema,
        getModel(uid: string) {
          return strapi.getModel(uid as UID.Schema);
        },
      })
    );
  };

  const createSanitizeInput = (options = {} as any) => {
    const { fields } = options;

    const permittedFields = fields.shouldIncludeAll ? null : getInputFields(fields.permitted);

    return async.pipe(
      // Remove fields hidden from the admin
      traverseEntity(omitHiddenFields, ctx),
      // Remove not allowed fields (RBAC)
      traverseEntity(removeDisallowedFields(permittedFields), ctx),
      // Remove roles from createdBy & updatedBy fields
      omitCreatorRoles
    );
  };

  const wrapSanitize = (createSanitizeFunction: any) => {
    const { getPermissionFields } = createPermissionFieldsCache(ability);

    /**
     * The result keeps the type of `data` (`unknown` stays `unknown`), so callers can type
     * their sanitized data. `sanitizeQuery` types its result as `unknown`.
     * At runtime, fields outside the user's permitted fields for the action are removed: from the
     * data for `sanitizeInput` and `sanitizeOutput`, and from `filters`, `sort`, `populate` and
     * `fields` for `sanitizeQuery`. Some fields are always permitted, such as `__component`, and
     * `id` and `documentId` for output and query: see `getInputFields`, `getOutputFields` and
     * `getQueryFields`.
     */
    function wrappedSanitize<T>(data: T, options?: any): Promise<T>;
    async function wrappedSanitize(data: unknown, options = {} as any): Promise<unknown> {
      if (Array.isArray(data)) {
        return Promise.all(data.map((entity: unknown) => wrappedSanitize(entity, options)));
      }

      const { subject, action: actionOverride } = getDefaultOptions(data, options);

      const { permittedFields, hasAtLeastOneRegistered, shouldIncludeAll } = getPermissionFields(
        actionOverride,
        subject
      );

      const sanitizeOptions = {
        ...options,
        fields: {
          shouldIncludeAll,
          permitted: permittedFields,
          hasAtLeastOneRegistered,
        },
      };

      const sanitizeFunction = createSanitizeFunction(sanitizeOptions);

      return sanitizeFunction(data);
    }

    // The generic signature does not say what each sanitizer of the contract returns
    return wrappedSanitize as WrappedSanitize;
  };

  const getDefaultOptions = (data: any, options: unknown) => {
    return defaults({}, options, { subject: asSubject(model, data), action });
  };

  /**
   * Omit creator fields' (createdBy & updatedBy) roles from the admin API responses
   */
  const omitCreatorRoles = <T extends object>(data: T) =>
    omit(data, [`${CREATED_BY_ATTRIBUTE}.roles`, `${UPDATED_BY_ATTRIBUTE}.roles`]);

  /**
   * Visitor used to remove hidden fields from the admin API responses
   */
  const omitHiddenFields = ({ key, schema }: any, { remove }: any) => {
    const isHidden = get(schema, ['config', 'attributes', key, 'hidden'], false);

    if (isHidden) {
      remove(key);
    }
  };

  /**
   * Visitor used to only select needed fields from the admin users entities & avoid leaking sensitive information
   */
  const pickAllowedAdminUserFields = ({ attribute, key, value }: any, { set }: any) => {
    const pickAllowedFields = (user: object) => pick(user, ADMIN_USER_ALLOWED_FIELDS);
    if (!attribute) {
      return;
    }

    if (attribute.type === 'relation' && attribute.target === 'admin::user' && value) {
      if (Array.isArray(value)) {
        set(key, value.map(pickAllowedFields));
      } else {
        set(key, pickAllowedFields(value));
      }
    }
  };

  /**
   * Visitor used to remove keys other than operators from the operator map of a scalar attribute, `id` or `documentId`
   */
  const removeNonOperatorKeys = ({ key, schema }: any, { remove }: any) => {
    if (traverse.isOperatorMapSchema(schema) && !isOperator(key)) {
      remove(key);
    }
  };

  /**
   * Visitor used to omit disallowed fields from the admin users entities & avoid leaking sensitive information
   */
  const omitDisallowedAdminUserFields = ({ key, attribute, schema }: any, { remove }: any) => {
    if (schema.uid === 'admin::user' && attribute && !ADMIN_USER_ALLOWED_FIELDS.includes(key)) {
      remove(key);
    }
  };

  const getInputFields = (fields = []) => {
    const nonVisibleAttributes = getNonVisibleAttributes(schema);
    const writableAttributes = getWritableAttributes(schema);

    const nonVisibleWritableAttributes = intersection(writableAttributes, nonVisibleAttributes);

    return [...new Set([...fields, ...COMPONENT_FIELDS, ...nonVisibleWritableAttributes])];
  };

  const getOutputFields = (fields = []) => {
    const nonWritableAttributes = getNonWritableAttributes(schema);
    const nonVisibleAttributes = getNonVisibleAttributes(schema);

    return [
      ...new Set([
        ...fields,
        ...STATIC_FIELDS,
        ...COMPONENT_FIELDS,
        ...nonWritableAttributes,
        ...nonVisibleAttributes,
        CREATED_AT_ATTRIBUTE,
        UPDATED_AT_ATTRIBUTE,
      ]),
    ];
  };

  const getQueryFields = (fields = []) => {
    const nonVisibleAttributes = getNonVisibleAttributes(schema);
    const writableAttributes = getWritableAttributes(schema);

    const nonVisibleWritableAttributes = intersection(writableAttributes, nonVisibleAttributes);

    return [
      ...new Set([
        ...fields,
        ...STATIC_FIELDS,
        ...COMPONENT_FIELDS,
        ...nonVisibleWritableAttributes,
        CREATED_AT_ATTRIBUTE,
        UPDATED_AT_ATTRIBUTE,
        PUBLISHED_AT_ATTRIBUTE,
        CREATED_BY_ATTRIBUTE,
        UPDATED_BY_ATTRIBUTE,
      ]),
    ];
  };

  // sanitizeQuery keeps its `unknown` result, so existing query callers keep their types
  const sanitizeQuery: SanitizeHelpers['sanitizeQuery'] = wrapSanitize(createSanitizeQuery);

  return {
    sanitizeOutput: wrapSanitize(createSanitizeOutput),
    sanitizeInput: wrapSanitize(createSanitizeInput),
    sanitizeQuery,
  };
};
