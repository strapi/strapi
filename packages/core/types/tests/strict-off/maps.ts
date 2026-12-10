import type { Core } from '../../src';
import type {
  DevelopController,
  DevelopMiddlewareFactory,
  DevelopPolicy,
  DevelopService,
  Equal,
  Expect,
} from './helpers';

// Plural accessors keep the legacy records, even for registered keys.
declare const mapChecks: [
  Expect<Equal<Core.Strapi['services'], Record<string, DevelopService>>>,
  Expect<Equal<Core.Strapi['controllers'], Record<string, DevelopController>>>,
  Expect<Equal<Core.Strapi['policies'], Record<string, DevelopPolicy>>>,
  Expect<Equal<Core.Strapi['plugins'], Record<string, Core.Plugin>>>,
  Expect<Equal<Core.Strapi['apis'], Record<string, Core.Module>>>,
  Expect<Equal<Core.PluginOf<'legacy'>['services'], Record<string, DevelopService>>>,
  Expect<Equal<Core.PluginOf<'legacy'>['controllers'], Record<string, DevelopController>>>,
  Expect<Equal<Core.PluginOf<'legacy'>['policies'], Record<string, DevelopPolicy>>>,
  Expect<Equal<Core.ModuleOf<'api::legacy'>['services'], Record<string, DevelopService>>>,
  Expect<Equal<Core.Strapi['services']['plugin::legacy.example'], DevelopService>>,
  Expect<Equal<Core.Strapi['controllers']['plugin::legacy.example'], DevelopController>>,
  Expect<Equal<Core.Strapi['policies']['plugin::legacy.hasRole'], DevelopPolicy>>,
  Expect<Equal<Core.Strapi['middlewares'], Record<string, DevelopMiddlewareFactory>>>,
  Expect<Equal<Core.PluginOf<'legacy'>['middlewares'], Record<string, Core.Middleware>>>,
  Expect<Equal<Core.ModuleOf<'api::legacy'>['middlewares'], Record<string, Core.Middleware>>>,
  Expect<Equal<Core.Strapi['middlewares']['plugin::legacy.timer'], DevelopMiddlewareFactory>>,
  Expect<Equal<Core.Strapi['services'][string], DevelopService>>,
  Expect<Equal<Core.PluginOf<'legacy'>['services']['example'], DevelopService>>,
  Expect<Equal<Core.ModuleOf<'api::legacy'>['services']['example'], DevelopService>>,
  Expect<Equal<Core.Strapi['admin'], Core.Module>>,
  Expect<Equal<Core.Strapi['admin']['services']['example'], DevelopService>>,
];
mapChecks satisfies unknown;
