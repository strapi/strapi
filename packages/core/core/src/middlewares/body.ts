import { createRequire } from 'node:module';
import fse from 'fs-extra';
import { defaultsDeep } from 'lodash';
import { koaBody, KoaBodyMiddlewareOptions } from 'koa-body';
import mime from 'mime-types';
import type Koa from 'koa';
import type { Core } from '@strapi/types';

import { getMultipartFileName } from '../utils/multipart-filename';

export type Config = KoaBodyMiddlewareOptions;

const defaults = {
  multipart: true,
  patchKoa: true,
};

// formidable's own default, applied when `formidable.maxFileSize` is not configured
export const DEFAULT_MAX_FILE_SIZE = 200 * 1024 * 1024;

const getMaxFileSize = (config: Config) => {
  const limit = Number(config.formidable?.maxFileSize);

  return Number.isFinite(limit) ? limit : DEFAULT_MAX_FILE_SIZE;
};

let usesLinearFileNameParsing = false;

/**
 * koa-body parses multipart requests with its own copy of formidable, whose filename reader
 * (`IncomingForm.prototype._getFileName`) takes time that grows with the square of the
 * Content-Disposition header's length. It is replaced, once per process, with one that follows
 * the same rules in linear time. The method is internal to formidable: if a later version drops
 * it, nothing is replaced.
 *
 * Remove once koa-body depends on a formidable release with a linear filename reader
 * (node-formidable/formidable#1127).
 */
const useLinearFileNameParsing = () => {
  if (usesLinearFileNameParsing) {
    return;
  }

  const formidable = createRequire(require.resolve('koa-body'))('formidable');
  const prototype = formidable?.IncomingForm?.prototype;

  if (prototype && typeof prototype._getFileName === 'function') {
    prototype._getFileName = getMultipartFileName;
  }

  usesLinearFileNameParsing = true;
};

function ensureFileMimeType(file: any): void {
  if (!file.type) {
    file.type = mime.lookup(file.name) || 'application/octet-stream';
  }
}

function getFiles(ctx: Koa.Context) {
  return ctx?.request?.files?.files;
}

function sortFilesAsSent(ctx: Koa.Context, sentOrder: Map<unknown, number>) {
  Object.values(ctx.request.files ?? {}).forEach((files) => {
    if (Array.isArray(files)) {
      files.sort((a, b) => (sentOrder.get(a) ?? 0) - (sentOrder.get(b) ?? 0));
    }
  });
}

const bodyMiddleware: Core.MiddlewareFactory<Config> = (config, { strapi }) => {
  const bodyConfig: Config = defaultsDeep({}, config, defaults);

  useLinearFileNameParsing();

  let gqlEndpoint: string | undefined;
  if (strapi.plugin('graphql')) {
    const { config: gqlConfig } = strapi.plugin('graphql');
    gqlEndpoint = gqlConfig('endpoint');
  }

  return async (ctx, next) => {
    // TODO: find a better way later
    if (gqlEndpoint && ctx.url === gqlEndpoint) {
      await next();
    } else {
      try {
        const sentOrder = new Map<unknown, number>();

        await koaBody({
          ...bodyConfig,
          formidable: {
            ...bodyConfig.formidable,
            onFileBegin(name, file) {
              sentOrder.set(file, sentOrder.size);
              bodyConfig.formidable?.onFileBegin?.call(this, name, file);
            },
          },
        })(ctx, async () => {});

        sortFilesAsSent(ctx, sentOrder);

        const files = getFiles(ctx);

        /**
         * in case the mime-type wasn't sent, Strapi tries to guess it
         * from the file extension, to avoid a corrupt database state
         */
        if (files) {
          if (Array.isArray(files)) {
            files.forEach(ensureFileMimeType);
          } else {
            ensureFileMimeType(files);
          }
        }

        await next();
      } catch (error) {
        if (
          error instanceof Error &&
          error.message &&
          error.message.includes('maxFileSize') &&
          error.message.includes('exceeded')
        ) {
          return ctx.payloadTooLarge('FileTooBig', {
            code: 'FileTooBig',
            limit: getMaxFileSize(bodyConfig),
          });
        }

        throw error;
      }
    }

    const files = getFiles(ctx);

    // clean any file that was uploaded
    if (files) {
      if (Array.isArray(files)) {
        // not awaiting to not slow the request
        Promise.all(files.map((file) => fse.remove(file.filepath)));
      } else if (files && files.filepath) {
        // not awaiting to not slow the request
        fse.remove(files.filepath);
      }
      delete ctx.request.files;
    }
  };
};

export { bodyMiddleware as body };
