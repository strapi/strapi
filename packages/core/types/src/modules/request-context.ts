import type { HttpContext } from './http';

export type RequestContextStore = HttpContext;

export interface RequestContext {
  get(): RequestContextStore | undefined;
  run<T = void>(store: RequestContextStore, cb: () => Promise<T> | T): Promise<T>;
}
