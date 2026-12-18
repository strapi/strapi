import type { ParameterizedContext } from 'koa';
import type { HttpContext } from './http';

export type RequestContextStore =
  ParameterizedContext | (Omit<HttpContext, 'state'> & { readonly state: Record<string, any> });

export interface RequestContext {
  get(): RequestContextStore | undefined;
  run<T = void>(store: RequestContextStore, cb: () => Promise<T> | T): Promise<T>;
}
