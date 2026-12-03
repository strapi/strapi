import type { Core } from '@strapi/types';

/**
 * Types the application's `src/index` module where an application writes it, and returns the
 * object it was given. `register`, `bootstrap` and `destroy` receive `{ strapi }` typed as
 * `Core.Strapi`, with no annotation, and editors complete them in JavaScript too. It does not
 * create or start an application: `createStrapi` does.
 *
 * Strapi calls each lifecycle detached from the module, so `this` is typed `void`: call shared
 * code through a local function, not `this`. Any key besides the three lifecycles fails at startup,
 * so the object literal rejects it.
 *
 * @example
 * import { defineApp } from '@strapi/strapi';
 *
 * export default defineApp({
 *   register({ strapi }) {},
 *   async bootstrap({ strapi }) {
 *     strapi.log.info('Bootstrapped');
 *   },
 * });
 *
 * @example
 * // JavaScript
 * const { defineApp } = require('@strapi/strapi');
 *
 * module.exports = defineApp({
 *   bootstrap({ strapi }) {},
 * });
 */
export const defineApp = (app: Core.AppModule & ThisType<void>): Core.AppModule => app;
