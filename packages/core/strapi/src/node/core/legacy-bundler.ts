import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * The file names `strapi build` and `strapi develop` read the webpack customisation from, up to
 * Strapi 5. Files like `webpack.config.example.js` are not listed: Strapi never read them.
 */
const WEBPACK_CONFIG_FILES = [
  'webpack.config.js',
  'webpack.config.cjs',
  'webpack.config.mjs',
  'webpack.config.ts',
  'webpack.config.cts',
  'webpack.config.mts',
];

class LegacyBundlerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LegacyBundlerError';
  }
}

/**
 * Strapi builds the admin panel with Vite only. A webpack customisation left in `src/admin`
 * would be ignored without a word, so stop and say how to port it.
 */
const assertNoWebpackConfig = async (cwd: string) => {
  const adminDir = path.join(cwd, 'src', 'admin');
  const found: string[] = [];

  for (const file of WEBPACK_CONFIG_FILES) {
    try {
      await fs.access(path.join(adminDir, file));
      found.push(path.join('src', 'admin', file));
    } catch {
      // not there
    }
  }

  if (found.length > 0) {
    throw new LegacyBundlerError(
      [
        `Found a webpack configuration: ${found.join(', ')}.`,
        'Strapi builds the admin panel with Vite only, so this file would be ignored.',
        'Port its customisations to src/admin/vite.config.ts (a function that receives and returns the Vite config), then delete it.',
        'If it only returns the config it receives, delete it.',
      ].join('\n')
    );
  }
};

/**
 * `--bundler` is gone. `--bundler vite` changes nothing, so it only warns; any other value fails.
 */
const assertViteBundler = (
  bundler: unknown,
  logger: { warn: (...args: unknown[]) => void }
): void => {
  if (bundler === undefined) {
    return;
  }

  if (bundler === 'vite') {
    logger.warn(
      '[@strapi/strapi]: --bundler is deprecated: the admin panel is always built with Vite.'
    );
    return;
  }

  throw new LegacyBundlerError(
    `--bundler ${String(bundler)} is not supported: Strapi builds the admin panel with Vite only. Remove the --bundler option.`
  );
};

export { assertNoWebpackConfig, assertViteBundler, LegacyBundlerError, WEBPACK_CONFIG_FILES };
