import type Koa from 'koa';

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
  ReleaseAction,
} from '../../../shared/contracts/release-actions';
import { getService } from '../utils';
import { RELEASE_ACTION_MODEL_UID } from '../constants';
import type { FindPageQuery } from '../services/release-action';

const releaseActionController = {
  async create(ctx: Koa.Context) {
    const releaseId: CreateReleaseAction.Request['params']['releaseId'] = ctx.params.releaseId;
    const releaseActionArgs = ctx.request.body as CreateReleaseAction.Request['body'];

    await validateReleaseAction(releaseActionArgs);

    const releaseActionService = getService('release-action', { strapi });
    const releaseAction = await releaseActionService.create(releaseId, releaseActionArgs);

    ctx.created({
      data: releaseAction,
    });
  },

  async createMany(ctx: Koa.Context) {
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

  async findMany(ctx: Koa.Context) {
    const releaseId: GetReleaseActions.Request['params']['releaseId'] = ctx.params.releaseId;
    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_ACTION_MODEL_UID,
    });

    const releaseActionService = getService('release-action', { strapi });

    await validateFindManyActionsParams(ctx.query, releaseActionService.getGroupByValues());

    const groupBy = ctx.query.groupBy as string | undefined;
    const pluginGroupBy = releaseActionService.getPluginGroupBy(groupBy);

    if (pluginGroupBy) {
      ctx.query.sort = pluginGroupBy.sort;
    } else {
      ctx.query.sort = groupBy === 'action' ? 'type' : groupBy;
    }

    delete ctx.query.groupBy;

    // `filter` passes the sanitizer untouched: it's validated above, and the service builds the
    // condition it stands for. The admin permissions manager returns sanitized queries as
    // `unknown`; sanitizing keeps a subset of the validated query.
    const query = (await permissionsManager.sanitizeQuery(ctx.query)) as FindPageQuery;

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

    const groupNames = pluginGroupBy
      ? await async.map(results, (action: ReleaseAction) => pluginGroupBy.getGroupName(action))
      : undefined;

    if (groupNames?.some((name: unknown) => typeof name !== 'string')) {
      throw new Error(`The group by "${groupBy}" must give a string for each entry`);
    }

    const groupedData = await releaseActionService.groupActions(
      sanitizedResults,
      query.sort,
      groupNames
    );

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

  async update(ctx: Koa.Context) {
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

  async delete(ctx: Koa.Context) {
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
