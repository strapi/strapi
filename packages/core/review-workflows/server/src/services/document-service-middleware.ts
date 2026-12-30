import { get } from 'lodash';
import type { Modules } from '@strapi/types';
import { errors } from '@strapi/utils';

import { ENTITY_STAGE_ATTRIBUTE } from '../constants/workflows';
import { WORKFLOW_UPDATE_STAGE } from '../constants/webhook-events';
import { getService } from '../utils';
import { hasStageAttribute } from '../utils/review-workflows';

type Middleware = Modules.Documents.Middleware.Middleware;

/**
 * Get the stage information of an entity
 * @param {String} uid
 * @param {Number} id
 * @returns {Object}
 */
const getEntityStage = async (uid: any, id: any, params: any) => {
  const entity = await strapi.documents(uid).findOne({
    ...params,
    documentId: id,
    status: 'draft',
    populate: {
      [ENTITY_STAGE_ATTRIBUTE]: {
        populate: {
          workflow: true,
        },
      },
    },
  });

  return entity?.[ENTITY_STAGE_ATTRIBUTE] ?? {};
};

/**
 * Get the stage of every draft a publish call targets: the draft of one locale, of several locales
 * (`locale` is then an array) or of all of them (`'*'`), which `findOne` does not accept.
 * A document without a draft in the targeted locales has no stage to return.
 */
const getDraftStages = async (uid: any, documentId: any, locale: any) => {
  const drafts = await strapi.documents(uid).findMany({
    filters: { documentId },
    locale,
    status: 'draft',
    populate: {
      [ENTITY_STAGE_ATTRIBUTE]: {
        populate: {
          workflow: true,
        },
      },
    },
  });

  return drafts.map((draft: any) => draft?.[ENTITY_STAGE_ATTRIBUTE] ?? {});
};

/**
 * An update creates a new locale of a document when the requested locale has no entry yet
 */
const isLocaleCreation = async (uid: any, params: any) => {
  const entry = await strapi.documents(uid).findOne({
    documentId: params.documentId,
    locale: params.locale,
    status: 'draft',
    fields: ['id'],
  });

  return entry === null;
};

/**
 * Ensures the entity is assigned to the default workflow stage
 */
const assignStageOnCreate: Middleware = async (ctx, next) => {
  if (ctx.action === 'update') {
    const data = ctx.params.data as Record<string, any> | undefined;

    if (data?.[ENTITY_STAGE_ATTRIBUTE] != null) {
      return next();
    }

    // Only a localized type with a stage attribute can get a new locale with a stage through an update
    if (
      hasStageAttribute(ctx.contentType) === false ||
      get(ctx.contentType, 'pluginOptions.i18n.localized') !== true
    ) {
      return next();
    }

    if ((await isLocaleCreation(ctx.contentType.uid, ctx.params)) === false) {
      return next();
    }
  } else if (ctx.action !== 'create' && ctx.action !== 'clone') {
    return next();
  }

  /**
   * Content types can have assigned workflows,
   * if the CT has one, assign a default value to the stage attribute if it's not present
   */
  const workflow = await getService('workflows').getAssignedWorkflow(ctx.contentType.uid, {
    populate: 'stages',
  });

  if (!workflow) {
    return next();
  }

  const data = ctx.params.data as Record<string, any>;

  // Assign the default stage if the entity doesn't have one
  if (ctx.params?.data && data[ENTITY_STAGE_ATTRIBUTE] == null) {
    data[ENTITY_STAGE_ATTRIBUTE] = { id: workflow.stages[0].id };
  }

  return next();
};

const handleStageOnUpdate: Middleware = async (ctx, next) => {
  if (ctx.action !== 'update') {
    return next();
  }

  const { documentId } = ctx.params;
  const data = ctx.params.data as any;

  if (data?.[ENTITY_STAGE_ATTRIBUTE] == null) {
    delete data?.[ENTITY_STAGE_ATTRIBUTE];
    return next();
  }

  /**
   * Get last stage of the entity
   */
  const previousStage = await getEntityStage(ctx.contentType.uid, documentId, ctx.params);

  const result = await next();

  if (!result) {
    return result;
  }

  // @ts-expect-error - Property 'strapi_stage' does not exist on type ...
  const updatedStage = result?.[ENTITY_STAGE_ATTRIBUTE];

  // Stage might be null if field is not populated
  if (updatedStage && previousStage?.id && previousStage.id !== updatedStage.id) {
    const model = strapi.getModel(ctx.contentType.uid);

    strapi.eventHub.emit(WORKFLOW_UPDATE_STAGE, {
      model: model.modelName,
      uid: model.uid,
      // TODO v6: Rename to "entry", which is what is used for regular CRUD updates
      entity: {
        // @ts-expect-error - Property 'id' does not exist on type 'number'
        id: result?.id,
        documentId,
        // @ts-expect-error - Property 'locale' does not exist on type 'number'
        locale: result?.locale,
        status: 'draft',
      },
      workflow: {
        id: previousStage.workflow.id,
        stages: {
          from: {
            id: previousStage.id,
            name: previousStage.name,
          },
          to: {
            id: updatedStage.id,
            name: updatedStage.name,
          },
        },
      },
    });
  }

  return result;
};

/**
 * Check if the entity is at the required stage before publish
 */
const checkStageBeforePublish: Middleware = async (ctx, next) => {
  if (ctx.action !== 'publish') {
    return next();
  }

  const workflow = await getService('workflows').getAssignedWorkflow(ctx.contentType.uid, {
    populate: 'stageRequiredToPublish',
  });

  if (!workflow || !workflow.stageRequiredToPublish) {
    return next();
  }

  const { documentId, locale } = ctx.params;
  const entryStages = await getDraftStages(ctx.contentType.uid, documentId, locale);

  // Every targeted locale must be at the required stage
  if (
    entryStages.length === 0 ||
    entryStages.some((entryStage: any) => entryStage.id !== workflow.stageRequiredToPublish.id)
  ) {
    throw new errors.ValidationError('Entry is not at the required stage to publish');
  }

  return next();
};

export default () => ({
  assignStageOnCreate,
  handleStageOnUpdate,
  checkStageBeforePublish,
});
