import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getConfigPath } from '../../utils/get-config-path';

describe('getConfigPath', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-tsconfig-'));
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  const writeFile = (relativePath: string, content = '{}') => {
    const filePath = path.join(rootDir, relativePath);

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);

    return filePath;
  };

  it('finds the config file in the given directory', () => {
    const configPath = writeFile('tsconfig.json');

    expect(getConfigPath(rootDir)).toBe(configPath);
  });

  it('finds the config file in an ancestor directory when requested', () => {
    const configPath = writeFile('tsconfig.json');
    const nestedDir = path.join(rootDir, 'src', 'api');

    fs.mkdirSync(nestedDir, { recursive: true });

    expect(getConfigPath(nestedDir, { ancestorsLookup: true })).toBe(configPath);
  });

  it('ignores a config file outside the given directory by default', () => {
    writeFile('tsconfig.json');
    const nestedDir = path.join(rootDir, 'src', 'api');

    fs.mkdirSync(nestedDir, { recursive: true });

    expect(getConfigPath(nestedDir)).toBeUndefined();
  });

  it('supports a custom config file name', () => {
    const configPath = writeFile('tsconfig.build.json');

    expect(getConfigPath(rootDir, { filename: 'tsconfig.build.json' })).toBe(configPath);
  });

  it('does not treat a directory named like the config file as a config file', () => {
    fs.mkdirSync(path.join(rootDir, 'tsconfig.json'));

    expect(getConfigPath(rootDir)).toBeUndefined();
  });

  it('returns undefined when there is no config file', () => {
    expect(getConfigPath(rootDir)).toBeUndefined();
  });
});

describe('package entry', () => {
  it('does not load typescript on import', () => {
    const typescriptEntry = require.resolve('typescript');

    expect(require.cache[typescriptEntry]).toBeUndefined();

    // eslint-disable-next-line node/no-missing-require
    require('../../index');

    expect(require.cache[typescriptEntry]).toBeUndefined();
  });
});
