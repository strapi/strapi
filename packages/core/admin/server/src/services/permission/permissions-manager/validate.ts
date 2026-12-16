import { omit, defaults, isEmpty, intersection, get, isObject } from 'lodash';
import { subject as asSubject } from '@casl/ability';

import {
  contentTypes,
  traverseEntity,
  traverse,
  validate,
  async,
  errors,
  createModelCache,
  isOperator,
} from '@strapi/utils';
import { createPermissionFieldsCache } from './permission-fields';

import { ADMIN_USER_ALLOWED_FIELDS } from '../../../domain/user';

const { ValidationError } = errors;
const { throwPassword, throwDisallowedFields } = validate.visitors;

const { constants, isScalarAttribute, getNonVisibleAttributes, getWritableAttributes } =
  contentTypes;
const {
  ID_ATTRIBUTE,
  DOC_ID_ATTRIBUTE,
  CREATED_AT_ATTRIBUTE,
  UPDATED_AT_ATTRIBUTE,
  PUBLISHED_AT_ATTRIBUTE,
  CREATED_BY_ATTRIBUTE,
  UPDATED_BY_ATTRIBUTE,
} = constants;

const COMPONENT_FIELDS = ['__component'];

const STATIC_FIELDS = [ID_ATTRIBUTE, DOC_ID_ATTRIBUTE];

const throwInvalidKey = ({ key, path }: { key: string; path?: string | null }) => {
  const msg = path && path !== key ? `Invalid key ${key} at ${path}` : `Invalid key ${key}`;

  throw new ValidationError(msg);
};

export default ({ action, ability, model }: any) => {
  const schema = strapi.getModel(model);

  // Create request-scoped model cache to avoid redundant getModel() calls
  const modelCache = createModelCache(strapi.getModel.bind(strapi));

  const ctx = {
    schema,
    getModel: modelCache.getModel,
  };

  const createValidateQuery = (options = {} as any) => {
    const { fields } = options;

    // TODO: validate relations to admin users in all validators
    const permittedFields = fields.shouldIncludeAll ? null : getQueryFields(fields.permitted);

    const createValidateFilters = (ctx: any) =>
      async.pipe(
        traverse.traverseQueryFilters(throwNonOperatorKeys, ctx),
        traverse.traverseQueryFilters(throwDisallowedFields(permittedFields), ctx),
        traverse.traverseQueryFilters(throwDisallowedAdminUserFields, ctx),
        traverse.traverseQueryFilters(throwPassword, ctx),
        traverse.traverseQueryFilters(({ key, value, path }) => {
          if (isObject(value) && isEmpty(value)) {
            throwInvalidKey({ key, path: path.attribute });
          }
        }, ctx)
      );

    const createValidateSort = (ctx: any) =>
      async.pipe(
        traverse.traverseQuerySort(throwDisallowedFields(permittedFields), ctx),
        traverse.traverseQuerySort(throwDisallowedAdminUserFields, ctx),
        traverse.traverseQuerySort(throwPassword, ctx),
        traverse.traverseQuerySort(({ key, attribute, value, path }) => {
          if (!isScalarAttribute(attribute) && isEmpty(value)) {
            throwInvalidKey({ key, path: path.attribute });
          }
        }, ctx)
      );

    const createValidateFields = (ctx: any) =>
      async.pipe(
        traverse.traverseQueryFields(throwDisallowedFields(permittedFields), ctx),
        traverse.traverseQueryFields(throwPassword, ctx)
      );

    const validateFilters = createValidateFilters(ctx);
    const validateSort = createValidateSort(ctx);
    const validateFields = createValidateFields(ctx);

    const validateNestedPopulate = async ({ key, value, schema, attribute, getModel }: any) => {
      if (attribute) {
        return;
      }

      const nestedCtx = { schema, getModel };

      if (key === 'sort') {
        await createValidateSort(nestedCtx)(value);
      }

      if (key === 'filters') {
        await createValidateFilters(nestedCtx)(value);
      }

      if (key === 'fields') {
        await createValidateFields(nestedCtx)(value);
      }
    };

    const validatePopulate = async.pipe(
      traverse.traverseQueryPopulate(throwDisallowedFields(permittedFields), ctx),
      traverse.traverseQueryPopulate(throwDisallowedAdminUserFields, ctx),
      traverse.traverseQueryPopulate(throwHiddenFields, ctx),
      traverse.traverseQueryPopulate(throwPassword, ctx),
      traverse.traverseQueryPopulate(validateNestedPopulate, ctx)
    );

    return async (query: any) => {
      if (query.filters) {
        await validateFilters(query.filters);
      }

      if (query.sort) {
        await validateSort(query.sort);
      }

      if (query.fields) {
        await validateFields(query.fields);
      }

      // a wildcard is always valid; its conversion will be handled by the entity service and can be optimized with sanitizer
      if (query.populate && query.populate !== '*') {
        await validatePopulate(query.populate);
      }

      return true;
    };
  };

  const createValidateInput = (options = {} as any) => {
    const { fields } = options;

    const permittedFields = fields.shouldIncludeAll ? null : getInputFields(fields.permitted);

    return async.pipe(
      // Remove fields hidden from the admin
      traverseEntity(throwHiddenFields, ctx),
      // Remove not allowed fields (RBAC)
      traverseEntity(throwDisallowedFields(permittedFields), ctx),
      // Remove roles from createdBy & updatedBy fields
      omitCreatorRoles
    );
  };

  const wrapValidate = (createValidateFunction: any) => {
    const { getPermissionFields } = createPermissionFieldsCache(ability);

    // TODO
    // @ts-expect-error define the correct return type
    const wrappedValidate = async (data, options = {}): Promise<unknown> => {
      if (Array.isArray(data)) {
        return Promise.all(data.map((entity: unknown) => wrappedValidate(entity, options)));
      }

      const { subject, action: actionOverride } = getDefaultOptions(data, options);

      const { permittedFields, hasAtLeastOneRegistered, shouldIncludeAll } = getPermissionFields(
        actionOverride,
        subject
      );

      const validateOptions = {
        ...options,
        fields: {
          shouldIncludeAll,
          permitted: permittedFields,
          hasAtLeastOneRegistered,
        },
      };

      const validateFunction = createValidateFunction(validateOptions);

      return validateFunction(data);
    };

    return wrappedValidate;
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
  const throwHiddenFields = ({ key, schema, path }: any) => {
    const isHidden = get(schema, ['config', 'attributes', key, 'hidden'], false);

    if (isHidden) {
      throwInvalidKey({ key, path: path.attribute });
    }
  };

  /**
   * Visitor used to reject keys other than operators in the operator map of a scalar attribute, `id` or `documentId`
   */
  const throwNonOperatorKeys = ({ key, schema, path }: any) => {
    if (traverse.isOperatorMapSchema(schema) && !isOperator(key)) {
      throwInvalidKey({ key, path: path.attribute });
    }
  };

  /**
   * Visitor used to omit disallowed fields from the admin users entities & avoid leaking sensitive information
   */
  const throwDisallowedAdminUserFields = ({ key, attribute, schema, path }: any) => {
    if (schema.uid === 'admin::user' && attribute && !ADMIN_USER_ALLOWED_FIELDS.includes(key)) {
      throwInvalidKey({ key, path: path.attribute });
    }
  };

  const getInputFields = (fields = []) => {
    const nonVisibleAttributes = getNonVisibleAttributes(schema);
    const writableAttributes = getWritableAttributes(schema);

    const nonVisibleWritableAttributes = intersection(writableAttributes, nonVisibleAttributes);

    return [...new Set([...fields, ...COMPONENT_FIELDS, ...nonVisibleWritableAttributes])];
  };

  const getQueryFields = (fields = []) => {
    return [
      ...new Set([
        ...fields,
        ...STATIC_FIELDS,
        ...COMPONENT_FIELDS,
        CREATED_AT_ATTRIBUTE,
        UPDATED_AT_ATTRIBUTE,
        PUBLISHED_AT_ATTRIBUTE,
      ]),
    ];
  };

  return {
    validateQuery: wrapValidate(createValidateQuery),
    validateInput: wrapValidate(createValidateInput),
  };
};
