import type { Core } from '@strapi/types';
import type { EnterpriseServices } from '../../../../server/src/types';

type ServiceName = keyof Strapi.Registries.PackageServices extends infer TUID
  ? TUID extends `admin::${infer TName}`
    ? TName
    : never
  : never;

/**
 * EE code runs with the EE edition merged, so EE-extended services have their EE shape and EE-only
 * services, `undefined` in CE, are defined.
 */
type EEService<TName extends ServiceName> = TName extends keyof EnterpriseServices
  ? EnterpriseServices[TName]
  : NonNullable<Core.ServiceFor<`admin::${TName}`>>;

type GetService = Core.IsStrict extends true
  ? <TName extends ServiceName>(name: TName, options?: { strapi: Core.Strapi }) => EEService<TName>
  : (name: string, options?: { strapi: Core.Strapi }) => Core.Service;

/**
 * Retrieves a registered admin service, including application overrides. Without strict types, as
 * on develop.
 */
export const getService: GetService = (
  name: string,
  { strapi }: { strapi: Core.Strapi } = { strapi: global.strapi }
) => {
  return strapi.service(`admin::${name}`) as any;
};

export default {
  getService,
};
