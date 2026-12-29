import type { Context } from 'koa';
import type { Core, Modules } from '@strapi/types';
import type { Services as ContentManagerServices } from '@strapi/content-manager/strapi-server';

import { async } from '@strapi/utils';
import type { queryParams } from '@strapi/utils';
import { getService } from '../utils';
import type { StageWithPermissions } from '../services/stage-permissions';
import type { PopulatedWorkflow } from '../types/services';
import { validateUpdateStageOnEntity, validateLocale } from '../validation/review-workflows';
import {
  STAGE_MODEL_UID,
  ENTITY_STAGE_ATTRIBUTE,
  STAGE_TRANSITION_UID,
} from '../constants/workflows';

/** A document read with its review workflow stage populated: `null` when the entry has no stage. */
type DocumentWithStage = Modules.Documents.AnyDocument & { strapi_stage?: { id: number } | null };

type UserAbility = Parameters<
  ContentManagerServices.PermissionCheckerService['create']
>[0]['userAbility'];

/**
 *
 * @param { Core.Strapi } strapi - Strapi instance
 * @param userAbility
 * @return { (Stage) => SanitizedStage }
 */
function sanitizeStage({ strapi }: { strapi: Core.Strapi }, userAbility: UserAbility) {
  const permissionChecker = strapi
    .plugin('content-manager')
    .service('permission-checker')
    .create({ userAbility, model: STAGE_MODEL_UID });

  return (entity: unknown) => permissionChecker.sanitizeOutput(entity);
}

/**
 * Converts the query string populate (`'*'`, `'a,b'`, `['a']`, `{ a: 'true' }`) into the shape
 * the database query accepts. A populate it cannot convert throws a ValidationError (400).
 */
function convertPopulate(
  { strapi }: { strapi: Core.Strapi },
  populate: queryParams.Params['populate']
) {
  return strapi.get('query-params').transform(STAGE_MODEL_UID, { populate }).populate;
}

export default {
  /**
   * List all stages
   */
  async find(ctx: Context) {
    const { workflow_id: workflowId } = ctx.params;
    const populate = convertPopulate({ strapi }, ctx.query.populate);
    const stagesService = getService('stages');
    const sanitizer = sanitizeStage({ strapi }, ctx.state.userAbility);

    const stages = await stagesService.find({
      workflowId,
      populate,
    });

    ctx.body = {
      data: await async.map(stages, sanitizer),
    };
  },
  /**
   * Get one stage
   */
  async findById(ctx: Context) {
    const { id, workflow_id: workflowId } = ctx.params;
    const populate = convertPopulate({ strapi }, ctx.query.populate);
    const stagesService = getService('stages');
    const sanitizer = sanitizeStage({ strapi }, ctx.state.userAbility);

    const stage = await stagesService.findById(id, {
      workflowId,
      populate,
    });

    if (stage === null) {
      return ctx.notFound("Stage doesn't exist");
    }

    ctx.body = {
      data: await sanitizer(stage),
    };
  },

  /**
   * Updates an entity's stage.
   * @async
   * @param {Object} ctx - The Koa context object.
   * @param {Object} ctx.params - An object containing the parameters from the request URL.
   * @param {string} ctx.params.model_uid - The model UID of the entity.
   * @param {string} ctx.params.id - The ID of the entity to update.
   * @param {Object} ctx.request.body.data - Optional data object containing the new stage ID for the entity.
   * @param {string} ctx.request.body.data.id - The ID of the new stage for the entity.
   * @throws {ApplicationError} If review workflows is not activated on the specified model UID.
   * @throws {ValidationError} If the `data` object in the request body fails to pass validation.
   * @returns {Promise<void>} A promise that resolves when the entity's stage has been updated.
   */
  async updateEntity(ctx: Context) {
    const stagesService = getService('stages');
    const stagePermissions = getService('stage-permissions');
    const workflowService = getService('workflows');

    const { model_uid: modelUID, id: documentId } = ctx.params;
    const { body, query = {} } = ctx.request;

    const { sanitizeOutput } = strapi
      .plugin('content-manager')
      .service('permission-checker')
      .create({ userAbility: ctx.state.userAbility, model: modelUID });

    // Load entity
    const locale = await validateLocale(query?.locale);
    const entity: DocumentWithStage | null = await strapi.documents(modelUID).findOne({
      documentId,
      // @ts-expect-error - locale should be also null in the doc service types
      locale,
      populate: [ENTITY_STAGE_ATTRIBUTE],
    });

    if (!entity) {
      ctx.throw(404, 'Entity not found');
    }

    // Validate if entity stage can be updated
    const canTransition = stagePermissions.can(
      STAGE_TRANSITION_UID,
      entity[ENTITY_STAGE_ATTRIBUTE]?.id
    );

    if (!canTransition) {
      ctx.throw(403, 'Forbidden stage transition');
    }

    const { id: stageId } = await validateUpdateStageOnEntity(
      { id: Number(body?.data?.id) },
      'You should pass an id to the body of the put request.'
    );

    const workflow = await workflowService.assertContentTypeBelongsToWorkflow(modelUID);
    workflowService.assertStageBelongsToWorkflow(stageId, workflow);

    const canTransitionTo = await stagePermissions.canTransitionToStage(stageId);
    if (!canTransitionTo) {
      ctx.throw(403, 'Forbidden stage transition');
    }

    const updatedEntity = await stagesService.updateEntity(
      // A document has the fields the service reads; its published parameter type is develop's.
      entity as Parameters<typeof stagesService.updateEntity>[0],
      modelUID,
      stageId
    );

    ctx.body = { data: await sanitizeOutput(updatedEntity) };
  },

  /**
   * List the other stages of the entity's workflow, each with `canTransitionTo`.
   * Without the "from" permission on the current stage, the list is empty. Otherwise it has every
   * other stage, in workflow order, with `canTransitionTo` false when no role of the user has the
   * "to" permission on it. The stages come without their permissions.
   * @async
   * @param {*} ctx
   * @param {string} ctx.params.model_uid - The model UID of the entity.
   * @param {string} ctx.params.id - The ID of the entity.
   * @throws {ApplicationError} If review workflows is not activated on the specified model UID.
   */
  async listAvailableStages(ctx: Context) {
    const stagePermissions = getService('stage-permissions');
    const workflowService = getService('workflows');

    const { model_uid: modelUID, id: documentId } = ctx.params;
    const { query = {} } = ctx.request;

    if (
      strapi
        .plugin('content-manager')
        .service('permission-checker')
        .create({ userAbility: ctx.state.userAbility, model: modelUID })
        .cannot.read()
    ) {
      return ctx.forbidden();
    }

    // Load entity
    const locale = (await validateLocale(query?.locale)) ?? undefined;
    const [entity, workflowCount, workflowResult]: [
      DocumentWithStage | null,
      number,
      PopulatedWorkflow<{ stages: { populate: { permissions: { populate: ['role'] } } } }> | null,
    ] = await Promise.all([
      strapi.documents(modelUID).findOne({
        documentId,
        locale,
        populate: [ENTITY_STAGE_ATTRIBUTE],
      }),
      workflowService.count(),
      workflowService.getAssignedWorkflow(modelUID, {
        populate: { stages: { populate: { permissions: { populate: ['role'] } } } },
      }),
    ]);

    const workflowStages = workflowResult ? workflowResult.stages : [];
    const entityStageId = entity?.[ENTITY_STAGE_ATTRIBUTE]?.id;
    const canTransition = stagePermissions.can(STAGE_TRANSITION_UID, entityStageId);

    const meta = {
      stageCount: workflowStages.length,
      workflowCount,
      canTransition,
    };

    // The entity may not exist yet for the requested locale (e.g. switching to a
    // locale that has not been saved).
    if (!entity) {
      if (!workflowResult) {
        ctx.throw(404, 'Entity not found');
      }

      ctx.body = {
        data: [],
        meta,
      };

      return;
    }

    if (!canTransition) {
      ctx.body = {
        data: [],
        meta,
      };

      return;
    }

    // The permissions carry the roles of each stage, which the user may not be allowed to read
    const data = workflowStages
      .filter((stage: { id: number }) => stage.id !== entityStageId)
      .map(({ permissions, ...stage }: { id: number } & StageWithPermissions) => ({
        ...stage,
        canTransitionTo: stagePermissions.canTransitionToStageWithPermissions({ permissions }),
      }));

    ctx.body = {
      data,
      meta,
    };
  },
};
