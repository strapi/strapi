// @ts-check

/** @type {import('eslint').Linter.Config} */
const config = {
  root: true,
  extends: ['eslint-config-custom/back/typescript'],
  parserOptions: {
    tsconfigRootDir: __dirname,
  },
  rules: {
    // Private test workspace: every dependency is a devDependency.
    'node/no-unpublished-import': 'off',
    'import/no-extraneous-dependencies': ['error', { devDependencies: true }],
    // The shared lint config targets old Node versions; the repo requires Node >= 22.
    'node/no-unsupported-features/node-builtins': 'off',
    'node/no-unsupported-features/es-builtins': 'off',
  },
  ignorePatterns: ['node_modules/', '.eslintrc.cjs', 'lint-staged.config.mjs', 'vitest.config.ts'],
  overrides: [
    {
      // Server scripts: CommonJS copied into the test apps and loaded by Strapi as is
      // (scaffoldServerScript in @strapi/tests-shared).
      files: ['tests/**/server/*.js'],
      rules: {
        '@typescript-eslint/no-var-requires': 'off',
        strict: 'off',
      },
    },
  ],
};

module.exports = config;
