import type { HttpContext, HttpNext } from '../modules/http';

export type Controller = Record<string, ControllerHandler>;
export interface ControllerHandler<TResponse = unknown> {
  (context: HttpContext, next: HttpNext): Promise<TResponse | void> | TResponse | void;
}
