import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  assertNoWebpackConfig,
  assertViteBundler,
  LegacyBundlerError,
  WEBPACK_CONFIG_FILES,
} from '../legacy-bundler';

describe('assertNoWebpackConfig', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-legacy-bundler-'));
    await fs.mkdir(path.join(cwd, 'src', 'admin'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('passes without a webpack config', async () => {
    await fs.writeFile(path.join(cwd, 'src', 'admin', 'vite.config.ts'), '');
    await fs.writeFile(path.join(cwd, 'src', 'admin', 'webpack.config.example.js'), '');

    await expect(assertNoWebpackConfig(cwd)).resolves.toBeUndefined();
  });

  it('passes without a src/admin folder', async () => {
    await fs.rm(path.join(cwd, 'src'), { recursive: true });

    await expect(assertNoWebpackConfig(cwd)).resolves.toBeUndefined();
  });

  it.each(WEBPACK_CONFIG_FILES)('stops on src/admin/%s', async (file) => {
    await fs.writeFile(path.join(cwd, 'src', 'admin', file), '');

    const error = await assertNoWebpackConfig(cwd).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LegacyBundlerError);
    expect((error as Error).message).toContain(path.join('src', 'admin', file));
    expect((error as Error).message).toContain('vite.config.ts');
  });
});

describe('assertViteBundler', () => {
  const logger = { warn: jest.fn() };

  afterEach(() => jest.clearAllMocks());

  it('does nothing without --bundler', () => {
    assertViteBundler(undefined, logger);

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns on --bundler vite', () => {
    assertViteBundler('vite', logger);

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('stops on --bundler webpack', () => {
    expect(() => assertViteBundler('webpack', logger)).toThrow(LegacyBundlerError);
  });
});
