import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { action } from '../ts/generate-types';

const mockResolveOutDir = jest.fn();
const mockCompileStrapi = jest.fn();

jest.mock('@strapi/typescript-utils', () => ({
  resolveOutDir: (...args: unknown[]) => mockResolveOutDir(...args),
  generators: { generate: jest.fn().mockResolvedValue({}) },
}));

jest.mock('@strapi/core', () => ({
  compileStrapi: (...args: unknown[]) => mockCompileStrapi(...args),
  createStrapi: () => ({ register: async () => ({ destroy: jest.fn() }) }),
}));

describe('ts:generate-types', () => {
  let distDir: string;
  let distContentAtCompile: string[] | undefined;

  beforeEach(async () => {
    distDir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-typegen-dist-'));
    // Outputs of a previous compile: the admin build, the TypeScript cache, and the compiled
    // config and content type of sources deleted since then
    await fs.mkdir(path.join(distDir, 'build'));
    await fs.writeFile(path.join(distDir, 'build', 'index.html'), '');
    await fs.writeFile(path.join(distDir, 'tsconfig.tsbuildinfo'), '');
    await fs.mkdir(path.join(distDir, 'config'));
    await fs.writeFile(path.join(distDir, 'config', 'custom.js'), '');
    await fs.mkdir(path.join(distDir, 'src', 'api', 'article'), { recursive: true });

    distContentAtCompile = undefined;
    mockCompileStrapi.mockReset();
    mockCompileStrapi.mockImplementation(async () => {
      distContentAtCompile = (await fs.readdir(distDir)).sort();
      return { appDir: '/app', distDir };
    });
    mockResolveOutDir.mockReset();
  });

  afterEach(async () => {
    await fs.rm(distDir, { recursive: true, force: true });
  });

  test('removes the stale outputs from the dist dir before it compiles a TypeScript app', async () => {
    mockResolveOutDir.mockResolvedValue(distDir);

    await action({ silent: true });

    expect(mockCompileStrapi).toHaveBeenCalledTimes(1);
    expect(distContentAtCompile).toEqual(['build', 'tsconfig.tsbuildinfo']);
    expect(await fs.readdir(path.join(distDir, 'build'))).toEqual(['index.html']);
  });

  test('does not touch any folder for a JavaScript app', async () => {
    // A JavaScript app has no outDir
    mockResolveOutDir.mockResolvedValue(undefined);

    await action({ silent: true });

    expect(mockCompileStrapi).toHaveBeenCalledTimes(1);
    expect(distContentAtCompile).toEqual(['build', 'config', 'src', 'tsconfig.tsbuildinfo']);
  });
});
