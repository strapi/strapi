import { has } from 'lodash';

import type { Core } from '@strapi/types';
import type { RawModule } from '../domain/module';

/**
 * Plugins keyed by name: with strict types, the module registered under `plugin::<name>` for each,
 * as the modules registry returns it. Without, as on develop.
 */
type PluginMap = Record<string, Core.IsStrict extends true ? Core.RegisteredModule : Core.Plugin>;

const pluginsRegistry = (strapi: Core.Strapi) => {
  const plugins: PluginMap = {};

  return {
    get(name: string) {
      return plugins[name];
    },
    getAll() {
      return plugins;
    },
    add(name: string, pluginConfig: Core.IsStrict extends true ? RawModule : Core.Plugin) {
      if (has(plugins, name)) {
        throw new Error(`Plugin ${name} has already been registered.`);
      }

      const pluginModule = strapi.get('modules').add(`plugin::${name}`, pluginConfig);
      plugins[name] = pluginModule;

      return plugins[name];
    },
  };
};

export default pluginsRegistry;
