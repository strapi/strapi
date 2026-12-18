/* eslint-disable @typescript-eslint/no-var-requires */
import os from 'os';
import path from 'path';
import _, { omit } from 'lodash';
import dotenv from 'dotenv';
import type { Core } from '@strapi/types';
import { strings } from '@strapi/utils';

import { getConfigUrls, getAbsoluteAdminUrl, getAbsoluteServerUrl } from './urls';
import loadConfigDir from './config-loader';
import { getDirs } from './get-dirs';
import { normalizeBasePath } from '../services/server/fetch-bridge';

import type { StrapiOptions } from '../Strapi';
import { version as strapiVersion } from '../../package.json';

dotenv.config({ path: process.env.ENV_PATH });

process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const defaultServerConfig = {
  host: process.env.HOST || os.hostname() || 'localhost',
  port: Number(process.env.PORT) || 1337,
  proxy: false,
  cron: { enabled: false },
  dirs: { public: './public' },
  transfer: {
    remote: {
      enabled: true,
    },
  },
  logger: {
    updates: {
      enabled: true,
    },
    startup: {
      enabled: true,
    },
  },
  openapi: {
    'content-api': {
      access: 'disabled',
      route: {
        path: '/openapi.json',
      },
      cache: {
        enabled: true,
        maxAgeMs: 60_000,
        filePath: '.strapi/openapi/content-api.json',
      },
    },
    admin: {
      access: 'disabled',
      route: {
        path: '/openapi.json',
      },
      cache: {
        enabled: true,
        maxAgeMs: 60_000,
        filePath: '.strapi/openapi/admin.json',
      },
    },
  },
} satisfies Partial<Core.Config.Server>;

const defaultConfig = {
  server: defaultServerConfig,
  admin: {} satisfies Partial<Core.Config.Admin>,
  api: {
    rest: {
      prefix: '/api',
    },
  } satisfies Partial<Core.Config.Api>,
};

export const loadConfiguration = (opts: StrapiOptions) => {
  const { appDir, distDir, autoReload = false, serveAdminPanel = true, basePath } = opts;

  const pkgJSON = require(path.resolve(appDir, 'package.json'));

  const configDir = path.resolve(distDir || process.cwd(), 'config');

  const rootConfig = {
    launchedAt: Date.now(),
    autoReload,
    environment: process.env.NODE_ENV,
    uuid: _.get(pkgJSON, 'strapi.uuid'),
    installId: _.get(pkgJSON, 'strapi.installId'),
    packageJsonStrapi: _.omit(_.get(pkgJSON, 'strapi', {}), 'uuid'),
    info: {
      ...pkgJSON,
      strapi: strapiVersion,
    },
    admin: {
      serveAdminPanel,
    },
  };

  // See packages/core/core/src/domain/module/index.ts for plugin config loading
  const baseConfig = omit(loadConfigDir(configDir), 'plugins'); // plugin config will be loaded later

  const envDir = path.resolve(configDir, 'env', process.env.NODE_ENV as string);
  const envConfig = loadConfigDir(envDir);

  const config = _.merge(rootConfig, defaultConfig, baseConfig, envConfig);

  const rawBasePath =
    basePath !== undefined
      ? basePath
      : (_.get(config, 'server.basePath', '') as string | undefined);
  const normalizedBasePath = normalizeBasePath(rawBasePath);
  _.set(config, 'server.basePath', normalizedBasePath);

  if (normalizedBasePath) {
    const rawServerUrl = _.get(config, 'server.url', '');
    if (!rawServerUrl) {
      _.set(config, 'server.url', normalizedBasePath);
    } else if (typeof rawServerUrl === 'string') {
      const serverPathname = rawServerUrl.startsWith('http')
        ? new URL(rawServerUrl).pathname.replace(/\/+$/, '')
        : `/${rawServerUrl.replace(/^\/+|\/+$/g, '')}`;
      if (serverPathname !== normalizedBasePath) {
        throw new Error(
          `Inconsistent Strapi configuration: server.basePath ("${normalizedBasePath}") does not match the path in server.url ("${rawServerUrl}").`
        );
      }
    }
  }

  const { serverUrl, adminUrl } = getConfigUrls(config);

  const serverAbsoluteUrl = getAbsoluteServerUrl(config);
  const adminAbsoluteUrl = getAbsoluteAdminUrl(config);

  const sameOrigin = new URL(adminAbsoluteUrl).origin === new URL(serverAbsoluteUrl).origin;

  const adminPath = sameOrigin
    ? adminUrl.replace(strings.getCommonPath(serverUrl, adminUrl), '')
    : new URL(adminUrl).pathname;

  _.set(config, 'server.url', serverUrl);
  _.set(config, 'server.absoluteUrl', serverAbsoluteUrl);
  _.set(config, 'admin.url', adminUrl);
  _.set(config, 'admin.path', adminPath);
  _.set(config, 'admin.absoluteUrl', adminAbsoluteUrl);
  _.set(config, 'dirs', getDirs(opts, config));

  return config;
};
