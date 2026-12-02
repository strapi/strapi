import type { Core } from '../../src';
import type { Equal, Expect } from './helpers';

// Without strict types, the bootstrap view is `Core.Strapi` itself: code typed with it compiles in
// both modes, and nothing changes for strict-off applications.
type BootstrapViewChecks = [
  Expect<Equal<Core.BootstrapStrapi, Core.Strapi>>,
  Expect<Equal<Core.BootstrapPluginOf<'i18n'>, Core.PluginOf<'i18n'>>>,
  Expect<Equal<Core.BootstrapModuleOf<'api::article'>, Core.ModuleOf<'api::article'>>>,
  Expect<Equal<Core.BootstrapPluginMap, Core.PluginMap>>,
  Expect<Equal<Core.BootstrapApiMap, Core.ApiMap>>,
];
declare const bootstrapViewChecks: BootstrapViewChecks;
bootstrapViewChecks satisfies unknown;
