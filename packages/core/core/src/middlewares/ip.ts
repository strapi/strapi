import koaIp from 'koa-ip';
import type { Core } from '@strapi/types';

export type Config = koaIp.KoaIPOptions;

export const ip: Core.MiddlewareFactory<Config> = (config) => {
  const middleware = koaIp(config);
  return (ctx, next) => middleware(ctx as any, next);
};
