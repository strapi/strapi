import { get, property, flow, pick, uniq, flatten } from 'lodash';
import { contentTypes as contentTypesUtils, errors, traverseEntity } from '@strapi/utils';
import type { Core, Data, Modules, UID } from '@strapi/types';
import type { FillFromLocale } from '../../../shared/contracts/content-manager';
import { getService } from '../utils';
import {
  validateGetNonLocalizedAttributesInput,
  validateFillFromLocaleInput,
} from '../validation/content-types';

const { ApplicationError } = errors;

const { PUBLISHED_AT_ATTRIBUTE } = contentTypesUtils.constants;

const getLocalesProperty = (permission: { properties?: { locales?: string[] } }): string[] =>
  get(permission, 'properties.locales', []);
const getFieldsProperty = property('properties.fields');

const getFirstLevelPath = (paths: string[]) => paths.map((path) => path.split('.')[0]);

/**
 * Sanitizes the related entries of the non localized fields, at any depth (e.g. in components),
 * with the user's content manager read permissions on their content type. The related entries the
 * user can't read only keep the fields identifying them.
 */
const sanitizeRelatedEntries = (
  model: UID.ContentType,
  userAbility: Modules.MCP.McpHandlerContext['userAbility'],
  data: Record<string, unknown>
) =>
  traverseEntity(
    async ({ key, value, attribute }, { set }) => {
      if (attribute?.type !== 'relation' || !value || typeof value !== 'object') {
        return;
      }

      const target = 'target' in attribute ? (attribute.target as UID.Schema) : undefined;
      const targetModel = target ? strapi.getModel(target) : undefined;

      if (
        targetModel?.modelType !== 'contentType' ||
        get(targetModel, 'pluginOptions.content-manager.visible', true) !== true
      ) {
        return;
      }

      const permissionChecker = strapi
        .plugin('content-manager')
        .service('permission-checker')
        .create({ userAbility, model: targetModel.uid });

      // The related entries are loaded without the attributes the read conditions use (e.g. the
      // creator): the shared sanitizer loads them, so only the rules matching an entry grant fields
      const entries = (Array.isArray(value) ? value : [value]) as Record<string, unknown>[];
      const sanitizedEntries: unknown[] = await permissionChecker.sanitizeReadEntries(entries);

      set(key, (Array.isArray(value) ? sanitizedEntries : sanitizedEntries[0]) as typeof value);
    },
    { schema: strapi.getModel(model), getModel: strapi.getModel.bind(strapi) },
    data
  );

const controller = {
  async getNonLocalizedAttributes(ctx) {
    const { user, userAbility } = ctx.state;
    const body = ctx.request.body as any;
    const { model, id, locale } = body;

    await validateGetNonLocalizedAttributesInput({ model, id, locale });

    const permissionChecker = strapi
      .plugin('content-manager')
      .service('permission-checker')
      .create({ userAbility, model });

    if (permissionChecker.cannot.read()) {
      return ctx.forbidden();
    }

    const {
      copyNonLocalizedAttributes,
      isLocalizedContentType,
      getNestedPopulateOfNonLocalizedAttributes,
    } = getService('content-types');

    const {
      default: { READ_ACTION, CREATE_ACTION },
    } = strapi.service('admin::constants');

    const modelDef = strapi.contentType(model);
    const attributesToPopulate = getNestedPopulateOfNonLocalizedAttributes(model);

    if (!isLocalizedContentType(modelDef)) {
      throw new ApplicationError(`Model ${model} is not localized`);
    }

    const params = modelDef.kind === 'singleType' ? {} : { id };

    const entity = await strapi.db
      .query(model)
      .findOne({ where: params, populate: attributesToPopulate });

    if (!entity) {
      return ctx.notFound();
    }

    const permissions = await strapi.service('admin::permission').findMany({
      where: {
        action: [READ_ACTION, CREATE_ACTION],
        subject: model,
        role: {
          id: user.roles.map((role: Pick<Data.Entity, 'id'>) => role?.id),
        },
      },
    });

    const localePermissions = permissions
      .filter((perm: any) => getLocalesProperty(perm).includes(locale))
      .map(getFieldsProperty);

    const permittedFields = flow(flatten, getFirstLevelPath, uniq)(localePermissions);

    const nonLocalizedFields = copyNonLocalizedAttributes(modelDef, entity);
    const pickedFields = pick(nonLocalizedFields, permittedFields);

    // Guard relations: omit fields that point to content types the user cannot read
    const sanitizedNonLocalizedFields = Object.fromEntries(
      Object.entries(pickedFields).filter(([key]) => {
        const attribute = modelDef.attributes?.[key] as any;
        if (attribute?.type === 'relation' && attribute.target) {
          return userAbility.can(READ_ACTION, attribute.target);
        }
        return true;
      })
    );

    const sanitizedRelatedEntries = await sanitizeRelatedEntries(
      model,
      userAbility,
      sanitizedNonLocalizedFields
    );

    const availableLocalesResult = await strapi.plugins['content-manager']
      .service('document-metadata')
      .getMetadata(model, entity, {
        availableLocales: true,
      });

    const availableLocales = availableLocalesResult.availableLocales.map((localeResult: any) =>
      pick(localeResult, ['id', 'locale', PUBLISHED_AT_ATTRIBUTE])
    );

    ctx.body = {
      nonLocalizedFields: sanitizedRelatedEntries,
      localizations: availableLocales.concat(
        pick(entity, ['id', 'locale', PUBLISHED_AT_ATTRIBUTE])
      ),
    };
  },

  async getFillFromLocaleData(ctx) {
    const { userAbility } = ctx.state;
    const { model } = ctx.params;

    await validateFillFromLocaleInput(ctx.query);

    const { documentId, sourceLocale, targetLocale } = ctx.query as unknown as Omit<
      FillFromLocale.Params,
      'model'
    >;

    const permissionChecker = strapi
      .plugin('content-manager')
      .service('permission-checker')
      .create({ userAbility, model });

    if (permissionChecker.cannot.read()) {
      return ctx.forbidden();
    }

    const fillFromLocaleService = getService('fill-from-locale');

    const rawDocument = await fillFromLocaleService.fetchRawDocument(
      model as UID.ContentType,
      sourceLocale,
      documentId
    );

    if (!rawDocument) {
      return ctx.notFound();
    }

    // Field-level filtering: strip fields the user cannot read on this content type
    const sanitizedDocument = await permissionChecker.sanitizeOutput(rawDocument);

    // Transform relations to target locale, skipping those the user cannot read
    const data = await fillFromLocaleService.transformDocument(
      sanitizedDocument as Record<string, unknown>,
      model as UID.ContentType,
      targetLocale,
      userAbility
    );

    ctx.body = { data };
  },
} satisfies Core.Controller;

export default controller;
