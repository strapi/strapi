import path from 'node:path';

import { format } from '../utils';
import type { Logger } from '../utils';

export type GeneratedFile = {
  /**
   * Absolute path the file is written to
   */
  filePath: string;
  /**
   * Application directory, the warning names the file relative to it
   */
  appDir: string;
  logger: Logger;
};

/**
 * Formats a strict types file with the project's Prettier config, and returns it unformatted, with
 * a warning, when formatting throws. A Prettier plugin may not handle the syntax only these files
 * use: `@trivago/prettier-plugin-sort-imports` 5.2.2 throws on `typeof import('./x.js')`. The file
 * is still valid, so the generation writes it rather than failing. `formatted` is `false` then, as
 * in the report of each generator (`GeneratorReport`).
 */
export const formatGeneratedFile = async (
  content: string,
  { filePath, appDir, logger }: GeneratedFile
): Promise<{ output: string; formatted: boolean }> => {
  try {
    return { output: await format(content), formatted: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const displayPath = path.relative(appDir, filePath).split(path.sep).join('/');

    logger.warn(
      `Could not format ${displayPath}, it is written unformatted: ${reason}. ` +
        "Check the plugins of the project's Prettier config."
    );

    return { output: content, formatted: false };
  }
};
