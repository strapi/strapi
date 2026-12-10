import type { Core } from '../../src';

/** Shared assertions for the strict-off program. */
export type { Equal, Expect } from '../helpers/assert';
/** Suggested names widen a type for completion without changing which values it accepts. */
export type SameValues<T, U> = [T] extends [U] ? ([U] extends [T] ? true : false) : false;

/**
 * Develop's shapes, written out from the merge base with develop, for the expected side of a pin:
 * a pin then compares with develop, not with the head's alias. Larger exported interfaces
 * (`Core.Plugin`, `Core.Module`, the event hub, the server) are compared with the merge base by
 * `yarn test:types:strict-off`.
 */
export type DevelopService = { [key: keyof any]: any };
export type DevelopController = Record<string, Core.ControllerHandler>;
export type DevelopPolicy<TConfig = unknown> =
  | {
      name: string;
      validator?: (config: unknown) => boolean;
      handler: Core.PolicyHandler<TConfig>;
    }
  | Core.PolicyHandler<TConfig>;
export type DevelopMiddlewareFactory<T = any> = (
  config: T,
  ctx: { strapi: Core.Strapi }
) => Core.MiddlewareHandler | void;
