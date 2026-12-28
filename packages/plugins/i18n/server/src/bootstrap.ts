import type { Schema, UID } from '@strapi/types';
import { isEqual } from 'lodash';
import { contentTypes as contentTypesUtils } from '@strapi/utils';
import { registerAuditEvents } from './audit-logs';
import { getService } from './utils';
import {
  getOriginalNonLocalizedLookup,
  getSiblingNonLocalizedLookups,
} from './utils/non-localized-original-data';
import { toComparableNonLocalizedData } from './utils/comparable-non-localized-data';

const registerModelsHooks = () => {
  strapi.db.lifecycles.subscribe({
    models: ['plugin::i18n.locale'],

    async afterCreate() {
      await getService('permissions').actions.syncSuperAdminPermissionsWithLocales();
    },

    async afterDelete() {
      await getService('permissions').actions.syncSuperAdminPermissionsWithLocales();
    },
  });

  strapi.documents.use(async (context, next) => {
    const schema: Schema.ContentType = context.contentType;

    if (!['create', 'update', 'discardDraft', 'publish'].includes(context.action)) {
      return next();
    }

    if (!getService('content-types').isLocalizedContentType(schema)) {
      return next();
    }

    // Build a populate array for all non localized fields within the schema
    const { getNestedPopulateOfNonLocalizedAttributes, copyNonLocalizedAttributes } =
      getService('content-types');
    const attributesToPopulate = getNestedPopulateOfNonLocalizedAttributes(schema.uid);

    // Compare against this locale + status, not an arbitrary row of the document.
    // Unscoped findOne can pick a published sibling while we write a draft (or
    // the reverse), which makes i18n sync overwrite the other tree.
    const localeParam = 'locale' in context.params ? context.params.locale : undefined;
    const defaultLocale = await getService('locales').getDefaultLocale();
    const originalWhere = getOriginalNonLocalizedLookup({
      documentId:
        'documentId' in context.params && typeof context.params.documentId === 'string'
          ? context.params.documentId
          : undefined,
      locale: localeParam,
      action: context.action,
      status: 'status' in context.params ? context.params.status : undefined,
      hasDraftAndPublish: contentTypesUtils.hasDraftAndPublish(schema),
      defaultLocale,
    });

    let originalData = originalWhere
      ? await strapi.db.query(schema.uid).findOne({
          where: originalWhere,
          populate: attributesToPopulate,
        })
      : null;

    // A new locale has no row yet, and the document service fills it from a
    // sibling. Compare that sibling so the copied values do not count as a
    // change that rewrites every other locale.
    if (!originalData) {
      const siblingLookups = getSiblingNonLocalizedLookups({
        original: originalWhere,
        locale: localeParam,
        defaultLocale,
      });

      for (const where of siblingLookups) {
        originalData = await strapi.db.query(schema.uid).findOne({
          where,
          populate: attributesToPopulate,
        });

        if (originalData) {
          break;
        }
      }
    }

    // Get the result of the document service action
    const result = (await next()) as any;

    // We may not have received a result with everything populated that we need
    // Use the id and populate built from non localized fields to get the full
    // result
    let resultID;
    // TODO: fix bug where an empty array can be returned
    if (Array.isArray(result?.entries) && result.entries[0]?.id) {
      resultID = result.entries[0].id;
    } else if (result?.id) {
      resultID = result.id;
    } else {
      return result;
    }

    const populatedResult = await strapi.db.query(schema.uid).findOne({
      where: { id: resultID },
      populate: attributesToPopulate,
    });

    const getModel = (modelUid: UID.Schema) => strapi.getModel(modelUid);
    const originalFields = toComparableNonLocalizedData(
      schema,
      copyNonLocalizedAttributes(schema, originalData),
      getModel,
      originalData?.locale
    );
    const currentFields = toComparableNonLocalizedData(
      schema,
      copyNonLocalizedAttributes(schema, populatedResult),
      getModel,
      populatedResult?.locale
    );

    // Only sync the non-localized fields that changed. A locale can keep its own value of a field
    // the sync left alone there, and copying it back when another field is saved would overwrite
    // the other locales.
    const changedAttributes = Object.keys(currentFields).filter((key) => {
      return !originalData || !isEqual(currentFields[key], originalFields[key]);
    });

    if (changedAttributes.length > 0) {
      await getService('localizations').syncNonLocalizedAttributes(
        populatedResult,
        schema,
        changedAttributes
      );
    }

    return result;
  });
};

export default async () => {
  const { sendDidInitializeEvent } = getService('metrics');
  const { initDefaultLocale } = getService('locales');
  const { sectionsBuilder, actions, engine } = getService('permissions');

  // Data
  await initDefaultLocale();

  // Sections Builder
  sectionsBuilder.registerLocalesPropertyHandler();

  // Actions
  await actions.registerI18nActions();
  actions.registerI18nActionsHooks();
  actions.updateActionsProperties();

  // Engine/Permissions
  engine.registerI18nPermissionsHandlers();

  // Hooks & Models
  registerModelsHooks();

  // Absent in CE, without the audit-logs license, or when disabled by config;
  // get() throws for services that were never added, so probe first.
  if (strapi.has('audit-logs-lifecycle')) {
    registerAuditEvents(strapi.get('audit-logs-lifecycle'));
  }

  // AI Localizations
  if (strapi.ai.admin.isAvailable()) {
    const aiTranslations = getService('ai-translations');

    if (!aiTranslations.hasProvider() && strapi.ai.admin.isStrapiManagedAiEnabled()) {
      aiTranslations.registerStrapiManagedProvider();
    }

    getService('ai-localizations').setupMiddleware();
  }

  sendDidInitializeEvent();
};
