import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { loadConfiguration } from '..';

describe('loadConfiguration', () => {
  let appDir: string;

  beforeEach(() => {
    appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-load-config-'));
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'app' }));
    fs.mkdirSync(path.join(appDir, 'config'));
  });

  afterEach(() => {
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

  describe('environment overrides of array values', () => {
    const writeEnvOverride = (content: string) => {
      const envDir = path.join(appDir, 'config', 'env', process.env.NODE_ENV as string);
      fs.mkdirSync(envDir, { recursive: true });
      fs.writeFileSync(path.join(envDir, 'server.js'), content);
    };

    beforeEach(() => {
      fs.writeFileSync(
        path.join(appDir, 'config', 'server.js'),
        "module.exports = { app: { keys: ['base1', 'base2', 'base3'] } };"
      );
    });

    it('replaces a base array with a shorter environment array instead of mixing items', () => {
      writeEnvOverride("module.exports = { app: { keys: ['env1'] } };");

      const config = loadConfiguration({ appDir, distDir: appDir });

      expect(config.server.app.keys).toEqual(['env1']);
    });

    it('replaces a base array with a longer environment array', () => {
      writeEnvOverride("module.exports = { app: { keys: ['env1', 'env2', 'env3', 'env4'] } };");

      const config = loadConfiguration({ appDir, distDir: appDir });

      expect(config.server.app.keys).toEqual(['env1', 'env2', 'env3', 'env4']);
    });

    it('keeps the base array when the environment array is empty', () => {
      writeEnvOverride('module.exports = { app: { keys: [] } };');

      const config = loadConfiguration({ appDir, distDir: appDir });

      expect(config.server.app.keys).toEqual(['base1', 'base2', 'base3']);
    });
  });
});
