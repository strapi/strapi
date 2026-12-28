import { Readable } from 'node:stream';
import { errors } from '@strapi/utils';
import type { Core } from '@strapi/types';

import { formatApplicationError, formatHttpError, formatInternalError } from '../services/errors';
import { isDatabaseInputError } from '../utils/database-input-errors';

declare module 'koa' {
  interface BaseResponse {
    _explicitStatus: boolean;
  }
}

const destroyPreviousBodyStream = (ctx: { body?: unknown }) => {
  if (ctx.body instanceof Readable && !ctx.body.destroyed) {
    ctx.body.destroy();
  }
};

const errorMiddleware: Core.MiddlewareFactory = (_, { strapi: injectedStrapi } = {} as any) => {
  return async (ctx, next) => {
    try {
      await next();

      if (!ctx.response._explicitStatus) {
        return ctx.notFound();
      }
    } catch (error) {
      destroyPreviousBodyStream(ctx);

      if (error instanceof errors.ApplicationError) {
        const { status, body } = formatApplicationError(error);
        ctx.status = status;
        ctx.body = body;
        return;
      }

      if (error instanceof errors.HttpError) {
        const { status, body } = formatHttpError(error);
        ctx.status = status;
        ctx.body = body;
        return;
      }

      // Routes that call strapi.db.query directly bypass the document and entity services,
      // so invalid input values reach this point as raw database errors.
      if (isDatabaseInputError(error) === true) {
        const { status, body } = formatApplicationError(new errors.ValidationError(error.message));
        ctx.status = status;
        ctx.body = body;
        return;
      }

      (injectedStrapi ?? strapi).log.error(error);

      const { status, body } = formatInternalError(error);
      ctx.status = status;
      ctx.body = body;
    }
  };
};

export { errorMiddleware as errors };
