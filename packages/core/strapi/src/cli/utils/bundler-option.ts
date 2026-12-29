import { InvalidArgumentError, Option } from 'commander';

/**
 * Vite is the only bundler. `--bundler vite` is still accepted, so the scripts of existing apps
 * keep working, and any other value is an error instead of a silent switch to Vite.
 */
const createBundlerOption = () =>
  new Option('--bundler [bundler]')
    .argParser((value: string) => {
      if (value !== 'vite') {
        throw new InvalidArgumentError(
          'The admin panel is always built with Vite. Remove --bundler, and move src/admin/webpack.config to src/admin/vite.config.'
        );
      }
      return value;
    })
    .hideHelp();

export { createBundlerOption };
