/* eslint-disable no-template-curly-in-string -- literal .npmrc content */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getRegistryAuthHeader } from '../registry-token';

const REGISTRY = 'https://registry.example.com';

describe('getRegistryAuthHeader', () => {
  let root: string;
  let home: string;
  let cwd: string;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-token-'));
    home = path.join(root, 'home');
    cwd = path.join(root, 'project');
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);

    // Ignore the npm config of the machine that runs the tests
    jest.spyOn(os, 'homedir').mockReturnValue(home);
    delete process.env.npm_config_userconfig;
    delete process.env.NPM_CONFIG_USERCONFIG;
    delete process.env.MY_NPM_TOKEN;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
    process.env = { ...originalEnv };
  });

  const writeNpmrc = (contents: string, dir = cwd) => {
    fs.writeFileSync(path.join(dir, '.npmrc'), contents);
  };

  it('returns undefined when no .npmrc credentials exist', () => {
    expect(getRegistryAuthHeader(REGISTRY, cwd)).toBeUndefined();
  });

  it('resolves a Bearer token from the matching nerf dart', () => {
    writeNpmrc('//registry.example.com/:_authToken=abc123\n');

    expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Bearer abc123');
  });

  it('matches a registry served under a sub-path (longest match first)', () => {
    writeNpmrc(
      [
        '//registry.example.com/:_authToken=root-token',
        '//registry.example.com/artifactory/api/npm/repo/:_authToken=scoped-token',
      ].join('\n')
    );

    expect(getRegistryAuthHeader(`${REGISTRY}/artifactory/api/npm/repo/`, cwd)).toBe(
      'Bearer scoped-token'
    );
  });

  it('supports legacy Basic _auth credentials', () => {
    writeNpmrc('//registry.example.com/:_auth=dXNlcjpwYXNz\n');

    expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Basic dXNlcjpwYXNz');
  });

  it('supports username and base64 encoded _password credentials', () => {
    const password = Buffer.from('pass').toString('base64');
    writeNpmrc(
      `//registry.example.com/:username=user\n//registry.example.com/:_password="${password}"\n`
    );

    expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Basic dXNlcjpwYXNz');
  });

  it.each(['"', "'"])('removes the %s quotes around a value', (quote) => {
    writeNpmrc(`//registry.example.com/:_auth=${quote}ZmFrZTpmYWtlMQ==${quote}\n`);

    expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Basic ZmFrZTpmYWtlMQ==');
  });

  describe('values', () => {
    it.each([
      ['abc123 # CI token', 'Bearer abc123'],
      ['abc123 ; CI token', 'Bearer abc123'],
      ['abc123#é', 'Bearer abc123'],
      ['abc\\#123\\;456', 'Bearer abc#123;456'],
      ['abc123\\', 'Bearer abc123\\'],
      ['"abc#123"', 'Bearer abc#123'],
      ["'abc;123'", 'Bearer abc;123'],
      // Not quoted as a whole, so npm cuts the comment but keeps the quotes
      ['"abc123" # CI token', 'Bearer "abc123"'],
    ])('reads %s like npm does', (value, expected) => {
      writeNpmrc(`//registry.example.com/:_authToken=${value}\n`);

      expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe(expected);
    });

    it('reads a key that has no slash before the colon', () => {
      writeNpmrc('//registry.example.com:_authToken=abc123\n');

      expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Bearer abc123');
    });

    it('reads a sub-path key that has no slash before the colon', () => {
      writeNpmrc('//registry.example.com/npm/repo:_authToken=abc123\n');

      expect(getRegistryAuthHeader(`${REGISTRY}/npm/repo/`, cwd)).toBe('Bearer abc123');
    });
  });

  describe('environment variables', () => {
    it.each(['${MY_NPM_TOKEN}', '${MY_NPM_TOKEN?}', '"${MY_NPM_TOKEN}"'])('expands %s', (value) => {
      process.env.MY_NPM_TOKEN = 'from-env';
      writeNpmrc(`//registry.example.com/:_authToken=${value}\n`);

      expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Bearer from-env');
    });

    it.each(['_authToken=${MY_NPM_TOKEN}', '_authToken=${MY_NPM_TOKEN?}', '_auth=${MY_NPM_TOKEN}'])(
      'sends no header for %s when the variable is not set',
      (setting) => {
        writeNpmrc(`//registry.example.com/:${setting}\n`);

        expect(getRegistryAuthHeader(REGISTRY, cwd)).toBeUndefined();
      }
    );
  });

  describe('credentials for another registry', () => {
    it.each(['_authToken=abc123', '_auth=dXNlcjpwYXNz'])(
      'ignores %s without a registry',
      (setting) => {
        writeNpmrc(`${setting}\n`);

        expect(getRegistryAuthHeader(REGISTRY, cwd)).toBeUndefined();
      }
    );

    it('ignores a token of a different host', () => {
      writeNpmrc('//other.example.com/:_authToken=abc123\n');

      expect(getRegistryAuthHeader(REGISTRY, cwd)).toBeUndefined();
    });
  });

  describe('config files', () => {
    it('reads the user .npmrc', () => {
      writeNpmrc('//registry.example.com/:_authToken=user-token\n', home);

      expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Bearer user-token');
    });

    it('prefers the project .npmrc over the user one', () => {
      writeNpmrc('//registry.example.com/:_authToken=user-token\n', home);
      writeNpmrc('//registry.example.com/:_authToken=project-token\n');

      expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Bearer project-token');
    });

    it.each(['npm_config_userconfig', 'NPM_CONFIG_USERCONFIG'])(
      'reads the user config from %s instead of the home directory',
      (name) => {
        const userConfig = path.join(root, 'custom-npmrc');
        fs.writeFileSync(userConfig, '//registry.example.com/:_authToken=custom-token\n');
        process.env[name] = userConfig;
        writeNpmrc('//registry.example.com/:_authToken=user-token\n', home);

        expect(getRegistryAuthHeader(REGISTRY, cwd)).toBe('Bearer custom-token');
      }
    );
  });
});
