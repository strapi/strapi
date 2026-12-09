import type Koa from 'koa';
import { errors } from '@strapi/utils';
import type { Data, Schema, UID } from '@strapi/types';
import { RELEASE_MODEL_UID } from '../constants';
import {
  validateCreateFromSkippedEntries,
  validateRelease,
  validatefindByDocumentAttachedParams,
} from './validation/release';
import type {
  CreateRelease,
  CreateReleaseFromSkippedEntries,
  UpdateRelease,
  GetRelease,
  GetReleases,
  GetReleasesByDocumentAttached,
  MapEntriesToReleases,
} from '../../../shared/contracts/releases';
import type { UserInfo } from '../../../shared/types';
import { getService } from '../utils';

// The admin form extensions: the release forms take plugin values under `plugins.<pluginId>`
interface ReleaseFormExtensions {
  internal_prepare: <TBody>(
    form: 'release',
    context: { body: TBody; user: unknown; ability: unknown; entityId?: Data.ID; copyOf?: Data.ID }
  ) => Promise<{
    data: Omit<TBody, 'plugins'>;
    save: <TEntity extends { id: Data.ID } | null>(
      saveEntity: () => Promise<TEntity>,
      undo?: (entity: NonNullable<TEntity>) => Promise<unknown>
    ) => Promise<TEntity>;
  }>;
  internal_markReadOnly: <TEntity extends { id: Data.ID }>(
    form: 'release',
    entities: TEntity[],
    context: { user: unknown; ability: unknown }
  ) => Promise<Array<TEntity & { readOnly?: true; readOnlyReason?: string }>>;
  internal_assertNotReadOnly: (
    form: 'release',
    entities: Array<{ id: Data.ID }>,
    context: { user: unknown; ability: unknown }
  ) => Promise<void>;
}

const getFormExtensions = () =>
  strapi.service('admin::form-extensions') as unknown as ReleaseFormExtensions;

const readOnlyContext = (ctx: Koa.Context) => ({
  user: ctx.state.user,
  ability: ctx.state.userAbility,
});

/**
 * The release of a route, or a 404: anything but plain digits, an id too large or a missing
 * release. Plugins only run with an id core matched
 */
const findRouteRelease = async (routeId: unknown) => {
  const id = parseReleaseId(routeId);
  const release =
    id === null
      ? null
      : await strapi.db.query(RELEASE_MODEL_UID).findOne({ where: { id }, select: ['id'] });

  if (id === null || !release) {
    throw new errors.NotFoundError(`No release found for id ${routeId}`);
  }

  return id;
};

// The largest id an integer column holds on Postgres: a larger one fails the query
const MAX_INTEGER_ID = 2147483647;

/**
 * The release id of a form route, with the rules of `parseRouteId` in `@strapi/admin`. Anything but plain decimal digits is `null`, so the route
 * answers 404 before plugins run: some databases still match ids such as `7e0`
 */
const parseReleaseId = (value: unknown): number | null => {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    return null;
  }

  const id = Number(value);

  return id <= MAX_INTEGER_ID ? id : null;
};

const releaseController = {
  /**
   * Find releases based on documents attached or not to the release.
   * If `hasEntryAttached` is true, it will return all releases that have the entry attached.
   * If `hasEntryAttached` is false, it will return all releases that don't have the entry attached.
   */
  async findByDocumentAttached(ctx: Koa.Context) {
    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_MODEL_UID,
    });
    await permissionsManager.validateQuery(ctx.query);
    const releaseService = getService('release', { strapi });
    // The admin permissions manager returns sanitized queries as `unknown`.
    const query = (await permissionsManager.sanitizeQuery(
      ctx.query
    )) as GetReleasesByDocumentAttached.Request['query'];

    await validatefindByDocumentAttachedParams(query);

    // If entry is a singleType, we need to manually add the entryDocumentId to the query
    const model = strapi.getModel(query.contentType as UID.ContentType) as Schema.ContentType;
    if (model.kind && model.kind === 'singleType') {
      const document = await strapi.db.query(model.uid).findOne({ select: ['documentId'] });

      if (!document) {
        throw new errors.NotFoundError(`No entry found for contentType ${query.contentType}`);
      }

      query.entryDocumentId = document.documentId;
    }

    const { contentType, hasEntryAttached, entryDocumentId, locale } = query;
    const isEntryAttached =
      typeof hasEntryAttached === 'string' ? Boolean(JSON.parse(hasEntryAttached)) : false;
    const entryActions = {
      contentType,
      entryDocumentId: entryDocumentId ?? null,
      ...(strapi.localization.isLocalizedContentType(model) && { locale: locale ?? null }),
    };

    if (isEntryAttached) {
      const releases = await releaseService.findMany({
        where: {
          releasedAt: null,
          actions: entryActions,
        },
        populate: {
          actions: {
            fields: ['type', 'isEntryValid', 'reason'],
            filters: entryActions,
          },
        },
      });

      ctx.body = { data: releases };
    } else {
      const relatedReleases = await releaseService.findMany({
        where: {
          releasedAt: null,
          actions: entryActions,
        },
      });

      const releases = await releaseService.findMany({
        where: {
          $or: [
            {
              id: {
                $notIn: relatedReleases.map((release) => release.id),
              },
            },
            {
              actions: null,
            },
          ],
          releasedAt: null,
        },
      });
      ctx.body = { data: releases };
    }
  },

  async findPage(ctx: Koa.Context) {
    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_MODEL_UID,
    });

    // Plugin list filters, read by the plugins that registered them
    const { plugins: _plugins, ...userQuery } = ctx.query;

    await permissionsManager.validateQuery(userQuery);

    const releaseService = getService('release', { strapi });

    const query = (await permissionsManager.sanitizeQuery(
      userQuery
    )) as GetReleases.Request['query'];
    const { results, pagination } = await releaseService.findPage(query);

    const notReadyCounts = await getService('release-action', { strapi }).countNotReadyByRelease(
      results.filter((release) => !release.releasedAt).map((release) => release.id)
    );

    const data = results.map((release) => {
      const { actions, ...releaseData } = release;
      const notReadyCount = notReadyCounts.get(release.id);

      return {
        ...releaseData,
        actions: {
          meta: {
            count: actions.count,
            ...(notReadyCount !== undefined && { notReadyCount }),
          },
        },
      };
    });

    const [pendingReleasesCount, statusCounts] = await Promise.all([
      strapi.db.query(RELEASE_MODEL_UID).count({ where: { releasedAt: null } }),
      releaseService.countByStatus(),
    ]);

    ctx.body = {
      data: await getFormExtensions().internal_markReadOnly('release', data, readOnlyContext(ctx)),
      meta: { pagination, pendingReleasesCount, statusCounts },
    };
  },

  async findOne(ctx: Koa.Context) {
    const id: GetRelease.Request['params']['id'] = ctx.params.id;

    const releaseService = getService('release', { strapi });
    const releaseActionService = getService('release-action', { strapi });
    const release = await releaseService.findOne(id, { populate: ['createdBy'] });
    if (!release) {
      throw new errors.NotFoundError(`Release not found for id: ${id}`);
    }

    const count = await releaseActionService.countActions({
      filters: {
        release: id,
      },
    });
    // Counted as for the releases list, so both say the same; absent for a release that ran
    const notReadyCount = (await releaseActionService.countNotReadyByRelease([release.id])).get(
      release.id
    );
    const sanitizedRelease = {
      ...release,
      createdBy: release.createdBy
        ? strapi.service('admin::user').sanitizeUser(release.createdBy)
        : null,
    };

    // Format the data object
    const data = {
      ...sanitizedRelease,
      actions: {
        meta: {
          count,
          ...(notReadyCount !== undefined && { notReadyCount }),
        },
      },
    };
    const [markedRelease] = await getFormExtensions().internal_markReadOnly(
      'release',
      [data],
      readOnlyContext(ctx)
    );

    ctx.body = { data: markedRelease };
  },

  async mapEntriesToReleases(ctx: Koa.Context) {
    const {
      contentTypeUid,
      documentIds,
      locale: queryLocale,
    } = ctx.query as MapEntriesToReleases.Request['query'];

    if (!contentTypeUid || !documentIds) {
      throw new errors.ValidationError('Missing required query parameters');
    }

    // The Content Manager sends the locale of its URL, whatever the content type
    const locale = strapi.localization.isLocalizedContentType(strapi.getModel(contentTypeUid))
      ? queryLocale
      : undefined;

    const releaseService = getService('release', { strapi });

    const releasesWithActions = await releaseService.findMany({
      where: {
        releasedAt: null,
        actions: {
          contentType: contentTypeUid,
          entryDocumentId: {
            $in: documentIds,
          },
          ...(locale !== undefined && { locale }),
        },
      },
      populate: {
        actions: true,
      },
    });

    const mappedEntriesInReleases = releasesWithActions.reduce(
      (
        acc: MapEntriesToReleases.Response['data'],
        release: (typeof releasesWithActions)[number]
      ) => {
        release.actions.forEach(
          (action: { contentType: string; entryDocumentId: string; locale?: string | null }) => {
            if (action.contentType !== contentTypeUid) {
              return;
            }

            if (locale && action.locale !== locale) {
              return;
            }

            if (!acc[action.entryDocumentId]) {
              acc[action.entryDocumentId] = [{ id: release.id, name: release.name }];
            } else {
              acc[action.entryDocumentId].push({ id: release.id, name: release.name });
            }
          }
        );

        return acc;
      },
      {} as MapEntriesToReleases.Response['data']
    );

    ctx.body = {
      data: mappedEntriesInReleases,
    };
  },

  async create(ctx: Koa.Context) {
    const user: UserInfo = ctx.state.user;
    const { data: releaseArgs, save } = await getFormExtensions().internal_prepare('release', {
      body: ctx.request.body as CreateRelease.Request['body'],
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });

    await validateRelease(releaseArgs);

    const releaseService = getService('release', { strapi });
    const release = await save(
      () => releaseService.create(releaseArgs, { user }),
      (created) => releaseService.delete(created.id)
    );

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_MODEL_UID,
    });

    ctx.created({
      data: await permissionsManager.sanitizeOutput(release),
    });
  },

  async createFromSkippedEntries(ctx: Koa.Context) {
    const user: UserInfo = ctx.state.user;
    // Plugins only run when the source release exists. A read-only source is refused: the
    // service carries its entries over without the action routes a plugin guards
    const sourceId = await findRouteRelease(ctx.params.id);

    await getFormExtensions().internal_assertNotReadOnly(
      'release',
      [{ id: sourceId }],
      readOnlyContext(ctx)
    );

    const { data: releaseArgs, save } = await getFormExtensions().internal_prepare('release', {
      body: ctx.request.body as CreateReleaseFromSkippedEntries.Request['body'],
      user: ctx.state.user,
      ability: ctx.state.userAbility,
      copyOf: sourceId,
    });

    await validateCreateFromSkippedEntries(releaseArgs);

    const releaseService = getService('release', { strapi });
    let actionsCount = 0;
    const release = await save(
      async () => {
        const created = await releaseService.createFromSkippedEntries(sourceId, releaseArgs, {
          user,
        });
        actionsCount = created.actionsCount;

        return created.release;
      },
      (created) => releaseService.delete(created.id)
    );

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_MODEL_UID,
    });

    ctx.created({
      data: {
        ...(await permissionsManager.sanitizeOutput(release)),
        actions: { meta: { count: actionsCount } },
      },
    });
  },

  async update(ctx: Koa.Context) {
    const user: UserInfo = ctx.state.user;
    const id = await findRouteRelease(ctx.params.id);

    // Before the plugin steps: a read-only release never reaches them
    await getFormExtensions().internal_assertNotReadOnly('release', [{ id }], readOnlyContext(ctx));

    const { data: releaseArgs, save } = await getFormExtensions().internal_prepare('release', {
      body: ctx.request.body as UpdateRelease.Request['body'],
      user: ctx.state.user,
      ability: ctx.state.userAbility,
      entityId: id,
    });

    await validateRelease(releaseArgs);

    const releaseService = getService('release', { strapi });

    const release = await save(() => releaseService.update(id, releaseArgs, { user }));

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: RELEASE_MODEL_UID,
    });

    ctx.body = {
      data: await permissionsManager.sanitizeOutput(release),
    };
  },

  async delete(ctx: Koa.Context) {
    const id = await findRouteRelease(ctx.params.id);

    await getFormExtensions().internal_assertNotReadOnly('release', [{ id }], readOnlyContext(ctx));

    const releaseService = getService('release', { strapi });
    const release = await releaseService.delete(id);

    ctx.body = {
      data: release,
    };
  },

  async publish(ctx: Koa.Context) {
    const id = await findRouteRelease(ctx.params.id);

    await getFormExtensions().internal_assertNotReadOnly('release', [{ id }], readOnlyContext(ctx));

    const releaseService = getService('release', { strapi });

    // The service audits the run itself, whoever the caller is
    const release = await releaseService.publish(id, { trigger: 'manual' });
    const { totalPublishedEntries, totalUnpublishedEntries, totalSkippedEntries } = release;

    ctx.body = {
      data: release,
      meta: {
        totalEntries: totalPublishedEntries + totalUnpublishedEntries + totalSkippedEntries,
        totalPublishedEntries,
        totalUnpublishedEntries,
        totalSkippedEntries,
      },
    };
  },
};

export default releaseController;
