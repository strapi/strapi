import { merge } from 'lodash';
import { async, type queryParams } from '@strapi/utils';

import type { Context } from 'koa';

import { getService } from '../utils';
import { ACTIONS, ASSET_USAGE_FUTURE_FLAG, FILE_MODEL_UID } from '../constants';
import { findEntityAndCheckPermissions } from './utils/find-entity-and-check-permissions';
import { extractIsUsedFilter } from './utils/is-used-filter';
import { validateGenerateAIMetadataBody } from './validation/admin/ai-metadata';
import {
  validateFindReferencesQuery,
  validateFindUsageCountsBody,
} from './validation/admin/asset-references';

const addUsageFilter = <TQuery extends { filters?: object }>(query: TQuery, isUsed: boolean) => {
  const usageFilter = {
    id: { [isUsed ? '$in' : '$notIn']: getService('file').getUsedFileIdsSubquery() },
  };

  return {
    ...query,
    filters: query.filters ? { $and: [query.filters, usageFilter] } : usageFilter,
  };
};

export default {
  async find(ctx: Context) {
    const {
      state: { userAbility },
    } = ctx;

    const defaultQuery = { populate: { folder: true } };

    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.read,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    // Plugin list filters, read by the plugins that registered them
    const { plugins: _plugins, ...queryWithoutPlugins } = ctx.query;
    const { query: userQuery, isUsed } = strapi.features.future.isEnabled(ASSET_USAGE_FUTURE_FLAG)
      ? extractIsUsedFilter(queryWithoutPlugins)
      : { query: queryWithoutPlugins, isUsed: undefined };

    // validate the incoming user query params
    await pm.validateQuery(userQuery);

    const query = await async.pipe(
      // Start by sanitizing the incoming query
      (q) => pm.sanitizeQuery(q),
      // Add the default query which should not be validated or sanitized
      (q) => merge({}, defaultQuery, q),
      // Add the dynamic filters based on permissions' conditions
      (q) => pm.addPermissionsQueryTo(q),
      // Added after validation and sanitization because the value is a knex subquery
      (q) => (isUsed === undefined ? q : addUsageFilter(q, isUsed))
    )(userQuery);

    const { results: files, pagination } = await getService('upload').findPage(
      query as queryParams.Params
    );

    // Sign file urls for private providers
    const signedFiles = await async.map(files, getService('file').signFileUrls);

    const sanitizedFiles = await pm.sanitizeOutput(signedFiles);

    return { results: sanitizedFiles, pagination };
  },

  async findOne(ctx: Context) {
    const {
      state: { userAbility },
      params: { id },
    } = ctx;

    const { pm, file } = await findEntityAndCheckPermissions(
      userAbility,
      ACTIONS.read,
      FILE_MODEL_UID,
      id
    );

    const signedFile = await getService('file').signFileUrls(file);
    ctx.body = await pm.sanitizeOutput(signedFile);
  },

  /**
   * `GET /upload/files/:id/references`
   *
   * The documents that use the file through a media field, one item per document. Documents the
   * user cannot read in the Content Manager are counted in `meta.counts.hidden` but never listed.
   */
  async findReferences(ctx: Context) {
    if (!strapi.features.future.isEnabled(ASSET_USAGE_FUTURE_FLAG)) {
      return ctx.notFound();
    }

    const {
      state: { userAbility },
      params: { id },
    } = ctx;

    const query = await validateFindReferencesQuery(ctx.query);

    const { file } = await findEntityAndCheckPermissions(
      userAbility,
      ACTIONS.read,
      FILE_MODEL_UID,
      id
    );

    ctx.body = await getService('assetReferences').findReferencesPage([file.id], {
      ...query,
      userAbility,
    });
  },

  /**
   * `POST /upload/files/usage-count`
   *
   * How many documents use a selection of files and folders, before it is deleted. A POST, as the
   * selection can hold thousands of ids. The counts include the documents the user cannot read,
   * without telling anything else about them. Selecting a file the user cannot read, directly or
   * through a folder, is a 403, like deleting the selection would be.
   */
  async findUsageCounts(ctx: Context) {
    if (!strapi.features.future.isEnabled(ASSET_USAGE_FUTURE_FLAG)) {
      return ctx.notFound();
    }

    const { userAbility } = ctx.state;
    const selection = await validateFindUsageCountsBody(ctx.request.body ?? {});

    ctx.body = await getService('assetReferences').findUsageCounts({ ...selection, userAbility });
  },

  async destroy(ctx: Context) {
    const { id } = ctx.params;
    const { userAbility } = ctx.state;

    const { pm, file } = await findEntityAndCheckPermissions(
      userAbility,
      ACTIONS.update,
      FILE_MODEL_UID,
      id
    );

    const [body] = await Promise.all([
      pm.sanitizeOutput(file, { action: ACTIONS.read }),
      getService('upload').remove(file),
    ]);

    ctx.body = body;
  },

  /**
   * `GET /upload/ai-metadata-jobs/pending-count`
   *
   * How many images a backfill job would have to process, i.e. those still
   * missing AI metadata, alongside the total image count.
   */
  async getAIMetadataPendingCount(ctx: Context) {
    const { userAbility } = ctx.state;

    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.read,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    const aiMetadataService = getService('aiMetadata');

    // Check if AI service is enabled
    if (!(await aiMetadataService.isEnabled())) {
      return ctx.badRequest('AI Metadata service is not enabled');
    }

    try {
      const { imagesWithoutMetadataCount, totalImages } =
        await aiMetadataService.countImagesWithoutMetadata();

      ctx.body = {
        imagesWithoutMetadataCount,
        totalImages,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to get AI metadata count';

      strapi.log.error('Failed to get AI metadata count', {
        message,
        error,
      });

      ctx.badRequest(message);
    }
  },

  /**
   * `POST /upload/ai-metadata-jobs`
   *
   * Create a backfill job that generates AI metadata for every image still
   * missing it, and return the job so the client can poll it. Processing runs
   * detached from this request; see `generateAIMetadata` for the synchronous
   * counterpart that works on an explicit selection.
   */
  async createAIMetadataJob(ctx: Context) {
    const { userAbility } = ctx.state;

    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.update,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    const aiMetadataService = getService('aiMetadata');

    // Check if AI service is enabled
    if (!(await aiMetadataService.isEnabled())) {
      return ctx.badRequest('AI Metadata service is not enabled');
    }

    try {
      // Get count first to check if there are images to process
      const result = await aiMetadataService.countImagesWithoutMetadata();

      if (result.imagesWithoutMetadataCount === 0) {
        ctx.body = {
          count: 0,
          message: 'No images without metadata found',
        };
        return;
      }

      // Create job
      const jobService = getService('aiMetadataJobs');
      const jobId = await jobService.createJob();

      // Start async processing (fire and forget)
      aiMetadataService.processExistingFiles(jobId, ctx.state.user).catch((err: Error) => {
        strapi.log.error('AI metadata job failed:', err);
      });

      // Return immediately with job ID
      ctx.body = {
        jobId,
        status: 'pending',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to generate AI metadata';
      const cause = error instanceof Error && error.cause ? String(error.cause) : undefined;

      strapi.log.error('AI metadata generation failed in controller', {
        message,
        cause,
        error,
      });

      ctx.badRequest(cause ? `${message}: ${cause}` : message);
    }
  },

  /**
   * `POST /upload/actions/generate-ai-metadata`
   *
   * Generate AI metadata for the explicit selection of files in the body,
   * synchronously: the request resolves once every file has been processed and
   * reports the outcome per file, so a single bad id or a non-image in the
   * selection never fails the whole batch.
   *
   * For the whole-library backfill, see `createAIMetadataJob`.
   */
  async generateAIMetadata(ctx: Context) {
    const { userAbility } = ctx.state;
    const { body } = ctx.request;

    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.update,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    const { fileIds } = await validateGenerateAIMetadataBody(body);

    const aiMetadataService = getService('aiMetadata');

    if (!(await aiMetadataService.isEnabled())) {
      return ctx.badRequest('AI Metadata service is not enabled');
    }

    const results = await aiMetadataService.generateForFiles(fileIds, ctx.state.user);

    ctx.body = { data: results };
  },

  /**
   * `GET /upload/ai-metadata-jobs/latest`
   *
   * The most recent backfill job, whatever its status, sent as the bare body
   * (see `GetLatestAIMetadataJob`). A client that reloads mid-run picks the
   * progress bar back up, and one that polls sees the run complete or fail.
   * 404s when no job exists or AI metadata is not enabled.
   *
   * A job whose server stopped or crashed is failed first, so the client sees
   * it fail without waiting for a server to restart. If that sweep fails, the
   * error is logged and the job is still sent: an error response would stop the
   * settings page polling a job that may still run.
   */
  async getLatestAIMetadataJob(ctx: Context) {
    if ((await getService('aiMetadata').isEnabled()) === false) {
      return ctx.notFound();
    }

    const jobService = getService('aiMetadataJobs');

    try {
      await jobService.failInterruptedJobs();
    } catch (error) {
      strapi.log.error(
        'Could not fail the interrupted AI metadata jobs before reading the latest one',
        {
          message: error instanceof Error ? error.message : String(error),
          error,
        }
      );
    }

    const job = await jobService.getLatestActiveJob();

    if (!job) {
      return ctx.notFound('No AI metadata job found');
    }

    ctx.body = job;
  },
};
