// @ts-check

/** @type {import('eslint').Linter.Config} */
const config = {
  root: true,
  extends: ['eslint-config-custom/back/typescript'],
  parserOptions: {
    tsconfigRootDir: __dirname,
  },
  ignorePatterns: [
    'node_modules/',
    '.eslintrc.cjs',
    'dist/',
    'bin/',
    'templates/',
    'jest.config.js',
    'rollup.config.mjs',
    'lint-staged.config.mjs',
    'vitest.config.ts',
  ],
};

module.exports = config;
