import type { Core } from '@strapi/types';

/** Names of the registered services under `TNamespace`, e.g. `user` for `admin::user`. */
type ServiceName<TNamespace extends string> =
  keyof Strapi.Registries.PackageServices extends infer TUID
    ? TUID extends `${TNamespace}${infer TName}`
      ? TName
      : never
    : never;

/** Without strict types, as on develop. */
type DevelopGetService = (name: string, options?: { strapi: Core.Strapi }) => Core.Service;

/**
 * Retrieves a registered admin service, including application overrides. Review Workflows only runs
 * in EE, where the EE-only admin services, `undefined` in CE, are defined.
 */
type GetAdminService = Core.IsStrict extends true
  ? <TName extends ServiceName<'admin::'>>(
      name: TName,
      options?: { strapi: Core.Strapi }
    ) => NonNullable<Core.ServiceFor<`admin::${TName}`>>
  : DevelopGetService;

export const getAdminService: GetAdminService = (
  name: string,
  { strapi }: { strapi: Core.Strapi } = { strapi: global.strapi }
) => {
  return strapi.service(`admin::${name}`) as any;
};

/**
 * Retrieves a registered Review Workflows service, including application overrides. The plugin
 * code only runs with the `review-workflows` feature, where its services, `undefined` otherwise,
 * are defined.
 */
type GetService = Core.IsStrict extends true
  ? <TName extends ServiceName<'plugin::review-workflows.'>>(
      name: TName,
      options?: { strapi: Core.Strapi }
    ) => NonNullable<Core.ServiceFor<`plugin::review-workflows.${TName}`>>
  : DevelopGetService;

export const getService: GetService = (name: string, { strapi } = { strapi: global.strapi }) => {
  return strapi.plugin('review-workflows').service<any>(name);
};

export default {
  getAdminService,
  getService,
};
