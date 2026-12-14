import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { cleanupDistDirectory } from '../clean-dist';
import { getTimer } from '../timer';

const createLogger = () => {
  const spinners: Array<{
    initialText: string;
    text: string;
    succeed: jest.Mock;
    fail: jest.Mock;
  }> = [];

  const logger = {
    warnings: 0,
    errors: 0,
    debug: jest.fn(),
    info: jest.fn(),
    success: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
    progressBar: jest.fn(),
    spinner: jest.fn((text: string) => {
      const spinner = {
        initialText: text,
        text,
        isSpinning: false,
        start: () => spinner,
        succeed: jest.fn(),
        fail: jest.fn(),
      };
      spinners.push(spinner);
      return spinner;
    }),
  };

  return { logger, spinners };
};

const listDir = async (dir: string) => (await fs.readdir(dir)).sort();

describe('cleanupDistDirectory', () => {
  // The app sits one level inside its own temp root: if the guard breaks, the parent dir case
  // cleans that root, not the system temp dir
  let rootDir: string;
  let appDir: string;
  let distDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-clean-dist-'));
    appDir = path.join(rootDir, 'app');
    await fs.mkdir(path.join(appDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(appDir, 'package.json'), '{}');

    // Outputs of a previous compile: the admin build, the TypeScript cache, and the compiled
    // config and content type of sources deleted since then
    distDir = path.join(appDir, 'dist');
    await fs.mkdir(path.join(distDir, 'build'), { recursive: true });
    await fs.writeFile(path.join(distDir, 'build', 'index.html'), '');
    await fs.writeFile(path.join(distDir, 'tsconfig.tsbuildinfo'), '');
    await fs.mkdir(path.join(distDir, 'config'));
    await fs.writeFile(path.join(distDir, 'config', 'custom.js'), '');
    await fs.mkdir(path.join(distDir, 'src', 'api', 'article'), { recursive: true });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  test('removes everything but the admin build and the TypeScript cache', async () => {
    const { logger, spinners } = createLogger();

    const result = await cleanupDistDirectory({ appDir, distDir, logger, timer: getTimer() });

    expect(result).toEqual({ status: 'cleaned' });
    expect(await listDir(distDir)).toEqual(['build', 'tsconfig.tsbuildinfo']);
    expect(await listDir(path.join(distDir, 'build'))).toEqual(['index.html']);
    expect(spinners).toHaveLength(1);
    expect(spinners[0].initialText).toBe(`Cleaning dist dir ${distDir}`);
    expect(spinners[0].text).toMatch(/^Cleaning dist dir \(\d+ms\)$/);
    expect(spinners[0].succeed).toHaveBeenCalledTimes(1);
  });

  test('skips an undefined dist dir (JavaScript app)', async () => {
    const { logger } = createLogger();

    const result = await cleanupDistDirectory({
      appDir,
      distDir: undefined,
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: 'skipped' });
    expect(logger.spinner).not.toHaveBeenCalled();
  });

  test('skips a dist dir that does not exist', async () => {
    const { logger } = createLogger();

    const result = await cleanupDistDirectory({
      appDir,
      distDir: path.join(appDir, 'missing'),
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: 'skipped' });
    expect(logger.spinner).not.toHaveBeenCalled();
  });

  test.each([
    ['the app dir', '.'],
    ['a parent of the app dir', '..'],
  ])('refuses to clean %s ("outDir": "%s") and keeps the sources', async (_, outDir) => {
    const { logger } = createLogger();
    const appContentBefore = await listDir(appDir);

    const result = await cleanupDistDirectory({
      appDir,
      distDir: path.resolve(appDir, outDir),
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: 'refused' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Not cleaning the dist dir'));
    expect(logger.spinner).not.toHaveBeenCalled();
    expect(await listDir(appDir)).toEqual(appContentBefore);
    expect(await listDir(appDir)).toEqual(expect.arrayContaining(['src', 'package.json']));
  });

  test.each([
    ['a symlink to the app dir', '.'],
    ['a symlink to a parent of the app dir', '..'],
  ])('refuses to clean %s and keeps the sources', async (_, target) => {
    const { logger } = createLogger();
    const linkedDistDir = path.join(rootDir, 'linked-dist');
    await fs.symlink(path.resolve(appDir, target), linkedDistDir);
    const appContentBefore = await listDir(appDir);

    const result = await cleanupDistDirectory({
      appDir,
      distDir: linkedDistDir,
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: 'refused' });
    expect(logger.spinner).not.toHaveBeenCalled();
    expect(await listDir(appDir)).toEqual(appContentBefore);
  });

  test('refuses to clean a symlink inside the app dir that points to a parent of the app dir', async () => {
    const { logger } = createLogger();
    const linkedDistDir = path.join(appDir, 'linked-dist');
    await fs.symlink(rootDir, linkedDistDir);

    const result = await cleanupDistDirectory({
      appDir,
      distDir: linkedDistDir,
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: 'refused' });
    expect(await listDir(appDir)).toEqual(expect.arrayContaining(['src', 'package.json']));
  });

  test('refuses to clean the app dir spelled in another case on a case-insensitive file system', async () => {
    const { logger } = createLogger();
    const otherCaseAppDir = path.join(rootDir, 'APP');
    // On a case-sensitive file system, that dir does not exist, so there is nothing to clean
    const isCaseInsensitive = await fs
      .access(otherCaseAppDir)
      .then(() => true)
      .catch(() => false);

    const result = await cleanupDistDirectory({
      appDir,
      distDir: otherCaseAppDir,
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: isCaseInsensitive === true ? 'refused' : 'skipped' });
    expect(await listDir(appDir)).toEqual(expect.arrayContaining(['src', 'package.json']));
  });

  test('cleans a dist dir whose name starts with ".." inside the app dir', async () => {
    const { logger } = createLogger();
    const dotDotDistDir = path.join(appDir, '..dist');
    await fs.mkdir(path.join(dotDotDistDir, 'config'), { recursive: true });

    const result = await cleanupDistDirectory({
      appDir,
      distDir: dotDotDistDir,
      logger,
      timer: getTimer(),
    });

    expect(result).toEqual({ status: 'cleaned' });
    expect(await listDir(dotDotDistDir)).toEqual([]);
  });

  test('ignores an entry removed between the read of the dir and its removal', async () => {
    const { logger } = createLogger();
    const readdir = fs.readdir;
    jest
      .spyOn(fs, 'readdir')
      .mockImplementationOnce(
        async (dir) => [...(await readdir(dir as string)), 'gone.js'] as never
      );

    const result = await cleanupDistDirectory({ appDir, distDir, logger, timer: getTimer() });

    expect(result).toEqual({ status: 'cleaned' });
    expect(await listDir(distDir)).toEqual(['build', 'tsconfig.tsbuildinfo']);
  });

  test('reports a failed removal', async () => {
    const { logger, spinners } = createLogger();
    const error = new Error('EACCES: permission denied');
    jest.spyOn(fs, 'rm').mockRejectedValueOnce(error);

    const result = await cleanupDistDirectory({ appDir, distDir, logger, timer: getTimer() });

    expect(result).toEqual({ status: 'failed', error });
    expect(spinners[0].text).toMatch(
      /^Error cleaning dist dir: Error: EACCES: permission denied \(\d+ms\)$/
    );
    expect(spinners[0].fail).toHaveBeenCalledTimes(1);
    expect(spinners[0].succeed).not.toHaveBeenCalled();
  });
});
