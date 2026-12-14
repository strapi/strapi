import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Logger } from '../logger';
import { loadTsConfig } from '../tsconfig';

const createLogger = () => ({ debug: jest.fn() }) as unknown as Logger;

describe('loadTsConfig', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-load-tsconfig-'));
  });

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('returns undefined when there is no config file', () => {
    expect(
      loadTsConfig({ cwd: rootDir, filename: 'tsconfig.json', logger: createLogger() })
    ).toBeUndefined();
  });

  it('loads the config file from the given directory', () => {
    const configPath = path.join(rootDir, 'tsconfig.json');
    fs.writeFileSync(configPath, JSON.stringify({ compilerOptions: { outDir: 'dist' } }));

    const config = loadTsConfig({
      cwd: rootDir,
      filename: 'tsconfig.json',
      logger: createLogger(),
    });

    expect(config?.path).toBe(configPath);
    expect(config?.config.options.outDir?.replace(/\\/g, '/')).toBe(
      path.join(rootDir, 'dist').replace(/\\/g, '/')
    );
  });

  it('finds the config file in an ancestor directory', () => {
    const configPath = path.join(rootDir, 'tsconfig.json');
    const nestedDir = path.join(rootDir, 'src', 'api');

    fs.writeFileSync(configPath, '{}');
    fs.mkdirSync(nestedDir, { recursive: true });

    const config = loadTsConfig({
      cwd: nestedDir,
      filename: 'tsconfig.json',
      logger: createLogger(),
    });

    expect(config?.path).toBe(configPath);
  });

  it('ignores a directory named like the config file', () => {
    fs.mkdirSync(path.join(rootDir, 'tsconfig.json'));

    expect(
      loadTsConfig({ cwd: rootDir, filename: 'tsconfig.json', logger: createLogger() })
    ).toBeUndefined();
  });
});
