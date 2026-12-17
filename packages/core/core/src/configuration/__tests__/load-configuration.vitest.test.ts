import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { loadConfiguration } from '..';

describe('loadConfiguration', () => {
  let appDir: string;
  const setEnvKeys: string[] = [];

  const setEnv = (key: string, value: string) => {
    setEnvKeys.push(key);
    process.env[key] = value;
  };

  beforeEach(() => {
    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-load-config-'));
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'app' }));
    fs.mkdirSync(path.join(appDir, 'config'));
  });

  afterEach(() => {
    while (setEnvKeys.length > 0) {
      const key = setEnvKeys.pop();
      if (key) {
        delete process.env[key];
      }
    }
    fs.rmSync(appDir, { recursive: true, force: true });
  });

  it('loads a user config/open file even when the open option is set', () => {
    fs.writeFileSync(
      path.join(appDir, 'config', 'open.js'),
      "module.exports = { provider: 'custom', enabled: true };"
    );

    const config = loadConfiguration({ appDir, distDir: appDir, open: true });

    expect(config.open).toEqual({ provider: 'custom', enabled: true });
  });

  it('does not add the open option to the app config', () => {
    const config = loadConfiguration({ appDir, distDir: appDir, open: false });

    expect(config).not.toHaveProperty('open');
  });

  it('loads configuration from STRAPI__* env vars without any config files', () => {
    fs.rmSync(path.join(appDir, 'config'), { recursive: true, force: true });

    setEnv('STRAPI__SERVER__HOST', '127.0.0.1');
    setEnv('STRAPI__SERVER__PORT', '4000');
    setEnv('STRAPI__SERVER__APP__KEYS', 'key1,key2');
    setEnv('STRAPI__ADMIN__AUTH__SECRET', 'env-secret');
    setEnv('STRAPI__API__REST__PREFIX', '/v1');
    setEnv('STRAPI__DATABASE__CONNECTION__CLIENT', 'sqlite');
    setEnv('STRAPI__DATABASE__CONNECTION__CONNECTION__FILENAME', '.tmp/data.db');

    const config = loadConfiguration({ appDir, distDir: appDir });

    expect(config.server.host).toBe('127.0.0.1');
    expect(config.server.port).toBe(4000);
    expect(config.server.app).toEqual({ keys: ['key1', 'key2'] });
    expect(config.admin.auth).toEqual({ secret: 'env-secret' });
    expect(config.api.rest.prefix).toBe('/v1');
    expect(config.database).toEqual({
      connection: {
        client: 'sqlite',
        connection: { filename: '.tmp/data.db' },
      },
    });
  });

  it('gives config files precedence over STRAPI__* env fallbacks and replaces arrays cleanly', () => {
    setEnv('STRAPI__SERVER__PORT', '4000');
    setEnv('STRAPI__SERVER__HOST', '127.0.0.1');
    setEnv('STRAPI__SERVER__APP__KEYS', 'envKey1,envKey2,envKey3');

    fs.writeFileSync(
      path.join(appDir, 'config', 'server.js'),
      "module.exports = { port: 5000, app: { keys: ['fileKey1'] } };"
    );

    const config = loadConfiguration({ appDir, distDir: appDir });

    // File wins for overlapping keys
    expect(config.server.port).toBe(5000);
    // File array replaces env array instead of index-merging
    expect(config.server.app.keys).toEqual(['fileKey1']);
    // Env fallback still applies for keys omitted from the file
    expect(config.server.host).toBe('127.0.0.1');
  });

  it('does not attach STRAPI__PLUGINS__* directly onto root config', () => {
    setEnv('STRAPI__PLUGINS__GRAPHQL__ENABLED', 'false');

    const config = loadConfiguration({ appDir, distDir: appDir });

    expect(config).not.toHaveProperty('plugins');
  });
});
