import type { BootstrapStrapi, IsStrict, Strapi } from '../../../core';

export type LifecycleMethod = ({ strapi }: { strapi: Strapi }) => Promise<unknown> | unknown;

/**
 * A bootstrap function. With strict types, it receives `BootstrapStrapi`: Strapi registered the
 * routes before it runs. A function typed `{ strapi: Core.Strapi }` still fits.
 */
export type BootstrapLifecycleMethod = IsStrict extends false
  ? LifecycleMethod
  : ({ strapi }: { strapi: BootstrapStrapi }) => Promise<unknown> | unknown;

export type Register = LifecycleMethod;
export type Bootstrap = BootstrapLifecycleMethod;
export type Destroy = LifecycleMethod;
