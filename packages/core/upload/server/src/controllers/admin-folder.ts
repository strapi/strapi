import { defaultsDeep } from 'lodash';

import type { Context } from 'koa';

import { errors } from '@strapi/utils';

import { getService } from '../utils';
import { FOLDER_MODEL_UID } from '../constants';
import { isIntegerId } from '../utils/integer-id';
import { validateCreateFolder, validateUpdateFolder } from './validation/admin/folder';
import type { Folder } from '../types';

export default {
  async findOne(ctx: Context) {
    const { id } = ctx.params;

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: FOLDER_MODEL_UID,
    });

    await permissionsManager.validateQuery(ctx.query);
    const query = await permissionsManager.sanitizeQuery(ctx.query);

    const { results } = await strapi.db.query(FOLDER_MODEL_UID).findPage(
      strapi.get('query-params').transform(
        FOLDER_MODEL_UID,
        defaultsDeep({}, query, {
          filters: { id },
          populate: {
            children: {
              count: true,
            },
            files: {
              count: true,
            },
          },
        })
      )
    );

    if (results.length === 0) {
      return ctx.notFound('folder not found');
    }

    ctx.body = {
      data: await permissionsManager.sanitizeOutput(results[0]),
    };
  },

  async find(ctx: Context) {
    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: FOLDER_MODEL_UID,
    });

    // Plugin list filters, read by the plugins that registered them
    const { plugins: _plugins, ...userQuery } = ctx.query;

    await permissionsManager.validateQuery(userQuery);
    const query = await permissionsManager.sanitizeQuery(userQuery);

    const dbQuery = strapi.get('query-params').transform(
      FOLDER_MODEL_UID,
      defaultsDeep({}, query, {
        populate: {
          children: {
            count: true,
          },
          files: {
            count: true,
          },
        },
      })
    );

    // Pagination is opt-in: a client that sends `page` or `pageSize` gets one
    // page plus the `pagination` metadata. Without them the endpoint keeps
    // returning every matching folder, which existing callers (destination
    // selects, the legacy picker) rely on.
    const isPaged = query.page != null || query.pageSize != null;

    // The query transform accepts any positive integer, even past
    // Number.MAX_SAFE_INTEGER. Such a limit or offset fails in the database
    // (500 on SQLite) or cannot be computed exactly, so reject it for both
    // pagination styles. 10 is findPage's default pageSize.
    const { page = 1, pageSize = 10, offset, limit } = dbQuery;
    const bounds = isPaged ? [pageSize, (page - 1) * pageSize] : [offset, limit];

    if (bounds.some((value) => value != null && !Number.isSafeInteger(value))) {
      throw new errors.PaginationError(
        `Invalid pagination parameters. pageSize, start, limit and the resulting offset must be at most ${Number.MAX_SAFE_INTEGER}`
      );
    }

    if (isPaged) {
      const { results, pagination } = await strapi.db.query(FOLDER_MODEL_UID).findPage(dbQuery);

      ctx.body = {
        data: await permissionsManager.sanitizeOutput(results),
        pagination,
      };

      return;
    }

    const results = await strapi.db.query(FOLDER_MODEL_UID).findMany(dbQuery);

    ctx.body = {
      data: await permissionsManager.sanitizeOutput(results),
    };
  },
  async create(ctx: Context) {
    const { user, userAbility } = ctx.state;
    // The folder `validateCreateFolder` checks below, and the values of the plugins
    const requestBody: Pick<Folder, 'name' | 'parent'> & { plugins?: unknown } = ctx.request.body;

    const { data: body, save } = await strapi
      .service('admin::form-extensions')
      .internal_prepare('upload-folder', { body: requestBody, user, ability: userAbility });

    await validateCreateFolder(body);

    const folderService = getService('folder');

    const folder = await save(
      () => folderService.create(body, { user }),
      (created: { id: number }) => folderService.deleteByIds([created.id])
    );

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: FOLDER_MODEL_UID,
    });

    ctx.created({
      data: await permissionsManager.sanitizeOutput(folder),
    });
  },

  async update(ctx: Context) {
    const { id } = ctx.params;
    const { user, userAbility } = ctx.state;

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      model: FOLDER_MODEL_UID,
    });

    const folderService = getService('folder');

    // Before the plugin steps, which get the folder's id. Postgres refuses a query on an id that
    // is not an integer
    if (!isIntegerId(id) || !(await folderService.exists({ id }))) {
      return ctx.notFound('folder not found');
    }

    const { data: body, save } = await strapi
      .service('admin::form-extensions')
      .internal_prepare('upload-folder', {
        body: ctx.request.body,
        user,
        ability: userAbility,
        entityId: Number(id),
      });

    await validateUpdateFolder(id)(body);

    const updatedFolder = await save(() => folderService.update(id, body, { user }));

    if (!updatedFolder) {
      return ctx.notFound('folder not found');
    }

    ctx.body = {
      data: await permissionsManager.sanitizeOutput(updatedFolder),
    };
  },

  async getStructure(ctx: Context) {
    const { getStructure } = getService('folder');

    const structure = await getStructure();

    ctx.body = {
      data: structure,
    };
  },
};
