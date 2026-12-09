import { async, errors } from '@strapi/utils';
import type { Core, UID } from '@strapi/types';
import { pick } from 'lodash';

import { getService as getContentManagerService } from '../../utils';
import { getService } from '../utils';
import type { HistoryVersions } from '../../../../shared/contracts';
import { validateRestoreVersion } from './validation/history-version';

/**
 * Parses pagination params and makes sure they're within valid ranges
 */
const getValidPagination = ({ page, pageSize }: { page: any; pageSize: any }) => {
  let pageNumber = 1;
  let pageSizeNumber = 20;

  if (page) {
    const parsedPage = parseInt(page, 10);

    if (!Number.isNaN(parsedPage) && parsedPage >= 1) {
      pageNumber = parsedPage;
    }
  }

  if (pageSize) {
    const parsedPageSize = parseInt(pageSize, 10);

    if (!Number.isNaN(parsedPageSize) && parsedPageSize >= 1 && parsedPageSize <= 100) {
      pageSizeNumber = parsedPageSize;
    }
  }

  return { page: pageNumber, pageSize: pageSizeNumber };
};

const createHistoryVersionController = ({ strapi }: { strapi: Core.Strapi }) => {
  return {
    async findMany(ctx) {
      const contentTypeUid = ctx.query.contentType as UID.ContentType;
      const isSingleType = strapi.getModel(contentTypeUid)?.kind === 'singleType';

      if (isSingleType && !contentTypeUid) {
        throw new errors.ForbiddenError('contentType is required');
      }

      if (!isSingleType && (!contentTypeUid || !ctx.query.documentId)) {
        throw new errors.ForbiddenError('contentType and documentId are required');
      }

      /**
       * There are no permissions specifically for history versions,
       * but we need to check that the user can read the content type
       */
      const permissionChecker = getContentManagerService('permission-checker').create({
        userAbility: ctx.state.userAbility,
        // The checks above require it to be the UID of a content type
        model: ctx.query.contentType as typeof contentTypeUid,
      });

      if (permissionChecker.cannot.read()) {
        return ctx.forbidden();
      }

      // Sanitizing keeps `contentType` and `documentId`, which the checks above require.
      const query = (await permissionChecker.sanitizeQuery(
        ctx.query
      )) as HistoryVersions.GetHistoryVersions.Request['query'];

      // Pick the params of this route explicitly. The query was sanitized for the content type,
      // not for the history version model, so any other key (e.g. `filters[data]`, which targets
      // the snapshot column) must not reach the history query.
      const { results, pagination } = await getService(strapi, 'history').findVersionsPage({
        query: {
          contentType: query.contentType,
          documentId: query.documentId,
          locale: query.locale,
          ...getValidPagination({ page: query.page, pageSize: query.pageSize }),
        },
        state: { userAbility: ctx.state.userAbility },
      });

      const sanitizedResults = await async.map(
        results,
        async (version: HistoryVersions.HistoryVersionDataResponse & { locale: string }) => {
          return {
            ...version,
            data: await permissionChecker.sanitizeOutput(version.data),
            createdBy: version.createdBy
              ? pick(version.createdBy, ['id', 'firstname', 'lastname', 'username', 'email'])
              : undefined,
          };
        }
      );

      return {
        data: sanitizedResults,
        meta: { pagination },
      };
    },

    async restoreVersion(ctx) {
      const request = ctx.request as unknown as HistoryVersions.RestoreHistoryVersion.Request;

      await validateRestoreVersion(request.body, 'contentType is required');

      const permissionChecker = getContentManagerService('permission-checker').create({
        userAbility: ctx.state.userAbility,
        model: request.body.contentType,
      });

      if (permissionChecker.cannot.update()) {
        throw new errors.ForbiddenError();
      }

      // Version ids are positive integers, other values cannot match a version
      const versionId = Number(request.params.versionId);
      if (Number.isInteger(versionId) === false || versionId < 1) {
        throw new errors.NotFoundError('History version not found');
      }

      const restoredDocument = await getService(strapi, 'history').restoreVersion(versionId);

      return {
        data: { documentId: restoredDocument.documentId },
      } satisfies HistoryVersions.RestoreHistoryVersion.Response;
    },
  } satisfies Core.Controller;
};

export { createHistoryVersionController };
