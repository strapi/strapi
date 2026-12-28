import compress from 'koa-compress';
import type { Core } from '@strapi/types';

export type Config = compress.CompressOptions;

export const compression: Core.MiddlewareFactory<Config> = (config) => {
  const middleware = compress(config);
  return (ctx, next) => middleware(ctx as any, next);
};
