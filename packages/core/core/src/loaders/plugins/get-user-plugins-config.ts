import { join } from 'path';
import fse from 'fs-extra';
import { mergeWith } from 'lodash';
import { loadEnvConfig } from '../../configuration/env-config-loader';
import { loadConfigFile } from '../../utils/load-config-file';

export interface PluginDeclaration {
  enabled: boolean;
  resolve: string;
  isModule: boolean;
}

const replaceArrays = (_objValue: unknown, srcValue: unknown) =>
  Array.isArray(srcValue) ? srcValue : undefined;

/**
 * Return user defined plugins' config:
 * 1. Load fallback config from `STRAPI__PLUGINS__*` environment variables
 * 2. Merge config from `config/plugins.js`
 * 3. Merge config from `config/env/{env}/plugins.js`
 */
export const getUserPluginsConfig = async () => {
  const globalUserConfigPath = join(strapi.dirs.dist.config, 'plugins.js');
  const currentEnvUserConfigPath = join(
    strapi.dirs.dist.config,
    'env',
    process.env.NODE_ENV as string,
    'plugins.js'
  );
  const envPluginsConfig = (loadEnvConfig().plugins ?? {}) as Record<
    string,
    PluginDeclaration | boolean
  >;
  let config: Record<string, PluginDeclaration | boolean> = { ...envPluginsConfig };

  // merge global user config if exists
  if (await fse.pathExists(globalUserConfigPath)) {
    config = mergeWith({}, config, loadConfigFile(globalUserConfigPath), replaceArrays);
  }

  // and merge user config by environment if exists
  if (await fse.pathExists(currentEnvUserConfigPath)) {
    config = mergeWith({}, config, loadConfigFile(currentEnvUserConfigPath), replaceArrays);
  }

  return config;
};
