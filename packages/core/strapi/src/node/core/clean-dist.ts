import fs from 'node:fs/promises';
import path from 'node:path';

import type { Logger } from '../../cli/utils/logger';
import { prettyTime, type TimeMeasurer } from './timer';

type CleanupDistResult =
  | { status: 'skipped' } // no dist dir, or it does not exist
  | { status: 'refused' } // the dist dir is the app dir or one of its parents
  | { status: 'cleaned' }
  | { status: 'failed'; error: unknown };

/**
 * The real path on disk: symlinks resolved and, on case-insensitive file systems, the case as stored.
 * Falls back to the resolved path when it cannot be read.
 */
const toRealPath = async (dir: string) => {
  try {
    return await fs.realpath(dir);
  } catch {
    return path.resolve(dir);
  }
};

/**
 * Whether `distDir` is the app dir or one of its parents. Cleaning such a dir deletes the sources.
 * It compares the real paths, so a symlink or a path in another case cannot get past it.
 */
const containsAppDir = async (distDir: string, appDir: string) => {
  const relativeAppDir = path.relative(await toRealPath(distDir), await toRealPath(appDir));

  if (relativeAppDir === '') {
    return true;
  }

  // On Windows, two dirs on different drives give an absolute path: they are not nested
  if (path.isAbsolute(relativeAppDir) === true) {
    return false;
  }

  const isOutsideDistDir =
    relativeAppDir === '..' || relativeAppDir.startsWith(`..${path.sep}`) === true;

  return isOutsideDistDir === false;
};

/**
 * Removes all non-admin build files from the dist directory.
 *
 * `tsc` never deletes the output of a source file that is gone, so a compile into a dist directory
 * that was not cleaned first keeps loading deleted config files, content types, etc.
 *
 * It keeps the admin build folder (`build`) and the TypeScript incremental cache (`*.tsbuildinfo`).
 * It refuses to clean a dist directory that is the app directory or one of its parents.
 */
const cleanupDistDirectory = async ({
  appDir,
  distDir,
  logger,
  timer,
}: {
  appDir: string;
  distDir: string | undefined;
  logger: Logger;
  timer: TimeMeasurer;
}): Promise<CleanupDistResult> => {
  if (
    !distDir || // we don't have a dist dir
    (await fs
      .access(distDir)
      .then(() => false)
      .catch(() => true)) // it doesn't exist -- if it does but no access, that will be caught later
  ) {
    return { status: 'skipped' };
  }

  if ((await containsAppDir(distDir, appDir)) === true) {
    logger.warn(
      `Not cleaning the dist dir ${distDir}: it is the app dir or one of its parents, cleaning it would delete the sources. Set "outDir" in tsconfig.json to a dir inside the app, for example "dist".`
    );
    return { status: 'refused' };
  }

  const timerName = `cleaningDist${Date.now()}`;
  timer.start(timerName);
  const cleaningSpinner = logger.spinner(`Cleaning dist dir ${distDir}`).start();

  try {
    const dirContent = await fs.readdir(distDir);
    const validFilenames = dirContent
      // Ignore the admin build folder and the TypeScript incremental cache
      .filter((filename) => filename !== 'build' && !filename.endsWith('.tsbuildinfo'));
    for (const filename of validFilenames) {
      // force: an entry removed in the meantime (e.g. by a develop reload) is not an error
      await fs.rm(path.resolve(distDir, filename), { recursive: true, force: true });
    }
  } catch (err: unknown) {
    const cleaningDuration = timer.end(timerName);
    cleaningSpinner.text = `Error cleaning dist dir: ${err} (${prettyTime(cleaningDuration)})`;
    cleaningSpinner.fail();
    return { status: 'failed', error: err };
  }

  const cleaningDuration = timer.end(timerName);
  cleaningSpinner.text = `Cleaning dist dir (${prettyTime(cleaningDuration)})`;
  cleaningSpinner.succeed();
  return { status: 'cleaned' };
};

export { cleanupDistDirectory };
export type { CleanupDistResult };
