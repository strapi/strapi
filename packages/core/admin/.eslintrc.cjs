// @ts-check

/** @type {import('eslint').Linter.Config} */
const config = {
  root: true,
  ignorePatterns: [
    'dist',
    '.eslintrc.cjs',
    'rollup.config.mjs',
    'coverage/',
    'lint-staged.config.mjs',
    'vitest.config.ts',
    'vitest.setup.ts',
  ],
  overrides: [
    {
      files: ['**/*'],
      excludedFiles: ['admin/**/*', 'server/**/*', 'shared/**/*'],
      extends: ['eslint-config-custom/back'],
    },
  ],
};

module.exports = config;
