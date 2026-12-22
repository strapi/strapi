import fse from 'fs-extra';
import { defaultsDeep } from 'lodash';
import { koaBody, KoaBodyMiddlewareOptions } from 'koa-body';
import mime from 'mime-types';
import type { Core } from '@strapi/types';

export type Config = KoaBodyMiddlewareOptions;

const defaults = {
  multipart: true,
  patchKoa: true,
};

const METHODS_WITHOUT_BODY = new Set(['GET', 'HEAD']);

// formidable's own default, applied when `formidable.maxFileSize` is not configured
export const DEFAULT_MAX_FILE_SIZE = 200 * 1024 * 1024;

const getMaxFileSize = (config: Config) => {
  const limit = Number(config.formidable?.maxFileSize);

  return Number.isFinite(limit) ? limit : DEFAULT_MAX_FILE_SIZE;
};

function ensureFileMimeType(file: any): void {
  if (!file.type) {
    file.type = mime.lookup(file.name) || 'application/octet-stream';
  }
}

function getFiles(ctx: { request?: { files?: { files?: any } } }) {
  return ctx?.request?.files?.files;
}

function sortFilesAsSent(
  ctx: { request?: { files?: Record<string, unknown> } },
  sentOrder: Map<unknown, number>
) {
  Object.values(ctx.request?.files ?? {}).forEach((files) => {
    if (Array.isArray(files)) {
      files.sort((a, b) => (sentOrder.get(a) ?? 0) - (sentOrder.get(b) ?? 0));
    }
  });
}

const bodyMiddleware: Core.MiddlewareFactory<Config> = (config, { strapi }) => {
  const bodyConfig: Config = defaultsDeep({}, config, defaults);

  let gqlEndpoint: string | undefined;
  if (strapi.plugin('graphql')) {
    const { config: gqlConfig } = strapi.plugin('graphql');
    gqlEndpoint = gqlConfig('endpoint');
  }

  return async (ctx, next) => {
    const matched = strapi.server?.matchRoute?.(ctx.method, ctx.path);
    if (matched?.route?.config?.rawBody === true) {
      return next();
    }

    // Fallback for GraphQL when its route has not explicitly opted into `rawBody: true`
    if (gqlEndpoint && ctx.url === gqlEndpoint) {
      await next();
    } else {
      try {
        const sentOrder = new Map<unknown, number>();

        if (!METHODS_WITHOUT_BODY.has((ctx.method || 'GET').toUpperCase())) {
          ctx.state.__bodyConsumed = true;
        }

        await koaBody({
          ...bodyConfig,
          formidable: {
            ...bodyConfig.formidable,
            onFileBegin(name, file) {
              sentOrder.set(file, sentOrder.size);
              bodyConfig.formidable?.onFileBegin?.call(this, name, file);
            },
          },
        })(ctx as any, async () => {});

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
