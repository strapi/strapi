import type { Modules } from '@strapi/types';

import { async } from '@strapi/utils';
import {
  validateReleaseAction,
  validateReleaseActionUpdateSchema,
  validateFindManyActionsParams,
} from './validation/release-action';
import type {
  CreateReleaseAction,
  CreateManyReleaseActions,
  GetReleaseActions,
  UpdateReleaseAction,
  DeleteReleaseAction,
} from '../../../shared/contracts/release-actions';
import { getService } from '../utils';
import { RELEASE_ACTION_MODEL_UID } from '../constants';

const releaseActionController = {
  async create(ctx: Modules.Http.HttpContext) {
    const releaseId: CreateReleaseAction.Request['params']['releaseId'] = ctx.params.releaseId;
    const releaseActionArgs = ctx.request.body as CreateReleaseAction.Request['body'];

    await validateReleaseAction(releaseActionArgs);

    const releaseActionService = getService('release-action', { strapi });
    const releaseAction = await releaseActionService.create(releaseId, releaseActionArgs);

    ctx.created({
      data: releaseAction,
    });
  },

  async createMany(ctx: Modules.Http.HttpContext) {
    const releaseId: CreateManyReleaseActions.Request['params']['releaseId'] = ctx.params.releaseId;
    const releaseActionsArgs = ctx.request.body as CreateManyReleaseActions.Request['body'];

    await Promise.all(
      releaseActionsArgs.map((releaseActionArgs) => validateReleaseAction(releaseActionArgs))
    );

    const { created, alreadyInRelease } = await getService('release-action', {
      strapi,
    }).createMany(releaseId, releaseActionsArgs);

    ctx.created({
      data: created,
      meta: {
        entriesAlreadyInRelease: alreadyInRelease,
        totalEntries: releaseActionsArgs.length,
      },
    });
  },

  async findMany(ctx: Modules.Http.HttpContext) {
    const releaseId: GetReleaseActions.Request['params']['releaseId'] = ctx.params.releaseId;
    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_ACTION_MODEL_UID,
    });

    await validateFindManyActionsParams(ctx.query);

    if (ctx.query.groupBy) {
      if (!['action', 'contentType', 'locale'].includes(ctx.query.groupBy as string)) {
        ctx.badRequest('Invalid groupBy parameter');
      }
    }

    ctx.query.sort = ctx.query.groupBy === 'action' ? 'type' : ctx.query.groupBy;
    delete ctx.query.groupBy;

    // `filter` passes the sanitizer untouched: it's validated above, and the service builds the
    // condition it stands for
    const query = await permissionsManager.sanitizeQuery(ctx.query);

    const releaseActionService = getService('release-action', { strapi });
    const { results, pagination } = await releaseActionService.findPage(releaseId, {
      ...query,
    });

    /**
     * Release actions can be related to entries of different content types.
     * We need to sanitize the entry output according to that content type.
     * So, we group the sanitized output function by content type.
     */
    const contentTypeOutputSanitizers = results.reduce((acc: Record<string, any>, action: any) => {
      if (acc[action.contentType]) {
        return acc;
      }

      const contentTypePermissionsManager = strapi
        .service('admin::permission')
        .createPermissionsManager({
          ability: ctx.state.userAbility,
          model: action.contentType,
        });

      acc[action.contentType] = contentTypePermissionsManager.sanitizeOutput;

      return acc;
    }, {});

    /**
     * sanitizeOutput doesn't work if you use it directly on the Release Action model, it doesn't sanitize the entries
     * So, we need to sanitize manually each entry inside a Release Action
     */
    const sanitizedResults = await async.map(results, async (action: any) => ({
      ...action,
      entry: action.entry
        ? await contentTypeOutputSanitizers[action.contentType](action.entry)
        : null,
    }));

    const groupedData = await releaseActionService.groupActions(sanitizedResults, query.sort);

    const contentTypes = await releaseActionService.getContentTypeModelsFromActions(results);

    const releaseService = getService('release', { strapi });
    const components = await releaseService.getAllComponents();

    ctx.body = {
      data: groupedData,
      meta: {
        pagination,
        contentTypes,
        components,
      },
    };
  },

  async update(ctx: Modules.Http.HttpContext) {
    const actionId: UpdateReleaseAction.Request['params']['actionId'] = ctx.params.actionId;
    const releaseId: UpdateReleaseAction.Request['params']['releaseId'] = ctx.params.releaseId;
    const releaseActionUpdateArgs = ctx.request.body as UpdateReleaseAction.Request['body'];

    await validateReleaseActionUpdateSchema(releaseActionUpdateArgs);

    const releaseActionService = getService('release-action', { strapi });

    const updatedAction = await releaseActionService.update(
      actionId,
      releaseId,
      releaseActionUpdateArgs
    );

    ctx.body = {
      data: updatedAction,
    };
  },

  async delete(ctx: Modules.Http.HttpContext) {
    const actionId: DeleteReleaseAction.Request['params']['actionId'] = ctx.params.actionId;
    const releaseId: DeleteReleaseAction.Request['params']['releaseId'] = ctx.params.releaseId;

    const releaseActionService = getService('release-action', { strapi });

    const deletedReleaseAction = await releaseActionService.delete(actionId, releaseId);

    ctx.body = {
      data: deletedReleaseAction,
    };
  },
};

export default releaseActionController;
