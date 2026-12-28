import type { HttpMiddleware } from '../modules/http';
import type * as UID from '../uid';

import type { Strapi } from './strapi';

export type MiddlewareFactory<T = any> = (
  config: T,
  ctx: { strapi: Strapi }
) => MiddlewareHandler | void;

export type MiddlewareName = UID.Middleware | string;

export type MiddlewareConfig = {
  name?: MiddlewareName | undefined;
  resolve?: string | undefined;
  config?: unknown | undefined;
};

export type MiddlewareHandler = HttpMiddleware;

export type Middleware = MiddlewareHandler | MiddlewareFactory;
