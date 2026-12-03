import fs from 'node:fs/promises';
import path from 'node:path';

import type { Logger } from '../../cli/utils/logger';
import { prettyTime, type TimeMeasurer } from './timer';

/**
 * Removes all non-admin build files from the dist directory.
 *
 * `tsc` never deletes the output of a source file that is gone, so a compile into a dist directory
 * that was not cleaned first keeps loading deleted config files, content types, etc.
 *
 * It keeps the admin build folder (`build`) and the TypeScript incremental cache (`*.tsbuildinfo`).
 */
// TODO @Nico refuse to clean when distDir is the app dir or one of its parents: it would delete the sources
const cleanupDistDirectory = async ({
  distDir,
  logger,
  timer,
}: {
  distDir: string | undefined;
  logger: Logger;
  timer: TimeMeasurer;
}) => {
  if (
    !distDir || // we don't have a dist dir
    (await fs
      .access(distDir)
      .then(() => false)
      .catch(() => true)) // it doesn't exist -- if it does but no access, that will be caught later
  ) {
    return;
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
      await fs.rm(path.resolve(distDir, filename), { recursive: true });
    }
  } catch (err: unknown) {
    const generatingDuration = timer.end(timerName);
    cleaningSpinner.text = `Error cleaning dist dir: ${err} (${prettyTime(generatingDuration)})`;
    cleaningSpinner?.fail();
    return;
  }

  const generatingDuration = timer.end(timerName);
  cleaningSpinner.text = `Cleaning dist dir (${prettyTime(generatingDuration)})`;
  cleaningSpinner?.succeed();
};

export { cleanupDistDirectory };
