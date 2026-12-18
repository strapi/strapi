import { defaultsDeep } from 'lodash';
import koaStatic from 'koa-static';
import type { Core } from '@strapi/types';

type Config = koaStatic.Options;

const defaults = {
  maxAge: 60000,
};

export const publicStatic: Core.MiddlewareFactory = (
  config: Config,
  { strapi }: { strapi: Core.Strapi }
) => {
  const { maxAge } = defaultsDeep({}, config, defaults);
  const staticDir = strapi.dirs.static.public;
  const serveStatic = koaStatic(staticDir, { maxage: maxAge, defer: true });

  strapi.server.routes([
    {
      method: 'GET',
      path: '/',
      handler(ctx) {
        ctx.redirect(strapi.config.get('admin.url', '/admin'));
      },
      config: { auth: false },
    },
  ]);

  return async (ctx, next) => {
    await next();
    if (
      (ctx.method === 'GET' || ctx.method === 'HEAD') &&
      ctx.status === 404 &&
      ctx.body == null &&
      !ctx.state.route &&
      !ctx.path.startsWith('/uploads/') &&
      ctx.path !== '/uploads'
    ) {
      await serveStatic(ctx as any, async () => {});
    }
  };
};
