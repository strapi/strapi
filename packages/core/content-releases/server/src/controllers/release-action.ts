import type Koa from 'koa';
import type { Modules, UID } from '@strapi/types';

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

type Entry = Modules.Documents.AnyDocument;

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
     * We need to sanitize the entry output according to that content type, with the content
     * manager permission checker, which also sanitizes the entries related to it with their own
     * content type's read permissions.
     * So, we group the sanitized output function by content type.
     */
    const contentTypeOutputSanitizers = new Map<
      UID.ContentType,
      (entry: Entry) => Promise<Entry>
    >();
    const getOutputSanitizer = (contentType: UID.ContentType) => {
      const existingSanitizer = contentTypeOutputSanitizers.get(contentType);

      if (existingSanitizer) {
        return existingSanitizer;
      }

      const permissionChecker = strapi
        .plugin('content-manager')
        .service('permission-checker')
        .create({ userAbility: ctx.state.userAbility, model: contentType });
      const sanitizer = (entry: Entry): Promise<Entry> => permissionChecker.sanitizeOutput(entry);

      contentTypeOutputSanitizers.set(contentType, sanitizer);

      return sanitizer;
    };

    /**
     * sanitizeOutput doesn't work if you use it directly on the Release Action model, it doesn't sanitize the entries
     * So, we need to sanitize manually each entry inside a Release Action
     */
    const sanitizedResults = await async.map(
      results,
      async (action: { contentType: UID.ContentType; entry?: Entry | null }) => ({
        ...action,
        entry: action.entry ? await getOutputSanitizer(action.contentType)(action.entry) : null,
      })
    );

    const groupNames = pluginGroupBy
      ? await async.map(results, (action: ReleaseAction) => pluginGroupBy.getGroupName(action))
      : undefined;

    if (groupNames?.some((name: unknown) => typeof name !== 'string')) {
      throw new Error(`The group by "${groupBy}" must give a string for each entry`);
    }

    const groupedData = await releaseActionService.groupActions(
      sanitizedResults,
      // Without strict types, `groupActions` keeps its published parameter, without `type`
      query.sort as Parameters<typeof releaseActionService.groupActions>[1],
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
