import type KoaRouter from '@koa/router';

import type { Core, Modules } from '../../src';
import type { Equal, Expect } from './helpers';

// `strapi.server` keeps the `@types/koa__router` types of develop: the router types written in
// `modules/server.ts` apply with strict types only.
declare const serverChecks: [
  Expect<Equal<Core.Strapi['server'], Modules.Server.Server>>,
  Expect<Equal<Core.Strapi['server']['router'], KoaRouter>>,
  Expect<Equal<ReturnType<Core.Strapi['server']['listRoutes']>, KoaRouter.Layer[]>>,
  Expect<Equal<ReturnType<Core.Strapi['server']['api']>, Modules.Server.API>>,
  Expect<Equal<ReturnType<Modules.Server.API['listRoutes']>, KoaRouter.Layer[]>>,
  Expect<Equal<Parameters<Modules.Server.API['use']>, [fn: KoaRouter.Middleware]>>,
  Expect<Equal<Parameters<Modules.Server.API['mount']>, [router: KoaRouter]>>,
];
serverChecks satisfies unknown;
