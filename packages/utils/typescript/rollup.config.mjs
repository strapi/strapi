import { baseConfig } from '../../../rollup.utils.mjs';

export default baseConfig({
  // The generators are loaded through a runtime require in `src/index.ts` so that importing the
  // package does not load the optional `typescript` peer dependency. Rollup cannot see that
  // require, so they are also declared as an entry to keep them in the build.
  input: {
    index: './src/index.ts',
    'generators/index': './src/generators/index.ts',
  },
  outDir: './dist',
  rootDir: './src',
});
