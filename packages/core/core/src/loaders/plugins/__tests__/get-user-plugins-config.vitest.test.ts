import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { getUserPluginsConfig } from '../get-user-plugins-config';

describe('getUserPluginsConfig', () => {
  let configDir: string;
  const setEnvKeys: string[] = [];
  const originalStrapi = (globalThis as { strapi?: unknown }).strapi;

  const setEnv = (key: string, value: string) => {
    setEnvKeys.push(key);
    process.env[key] = value;
  };

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-plugins-config-'));
    (globalThis as { strapi?: unknown }).strapi = {
      dirs: {
        dist: {
          config: configDir,
        },
      },
    };
  });

  afterEach(() => {
    while (setEnvKeys.length > 0) {
      const key = setEnvKeys.pop();
      if (key) {
        delete process.env[key];
      }
    }
    (globalThis as { strapi?: unknown }).strapi = originalStrapi;
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('loads plugin config fallbacks from STRAPI__PLUGINS__* when config/plugins.js is absent', async () => {
    setEnv('STRAPI__PLUGINS__USERS_PERMISSIONS__ENABLED', 'true');
    setEnv('STRAPI__PLUGINS__USERS_PERMISSIONS__CONFIG__JWT_SECRET', 'env-jwt');

    const config = await getUserPluginsConfig();

    expect(config).toEqual({
      'users-permissions': {
        enabled: true,
        config: {
          jwtSecret: 'env-jwt',
        },
      },
    });
  });

  it('gives config/plugins.js precedence over STRAPI__PLUGINS__* env fallbacks', async () => {
    setEnv('STRAPI__PLUGINS__USERS_PERMISSIONS__CONFIG__JWT_SECRET', 'env-jwt');
    setEnv('STRAPI__PLUGINS__USERS_PERMISSIONS__CONFIG__REGISTER__ALLOWED_FIELDS', 'bio');
    setEnv('STRAPI__PLUGINS__GRAPHQL__ENABLED', 'false');

    fs.writeFileSync(
      path.join(configDir, 'plugins.js'),
      "module.exports = { 'users-permissions': { config: { jwtSecret: 'file-jwt' } } };"
    );

    const config = await getUserPluginsConfig();

    expect(config).toEqual({
      'users-permissions': {
        config: {
          jwtSecret: 'file-jwt',
          register: {
            allowedFields: 'bio',
          },
        },
      },
      graphql: {
        enabled: false,
      },
    });
  });
});
