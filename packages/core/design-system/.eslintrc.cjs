// @ts-check

/** @type {import('eslint').Linter.Config} */
const config = {
  root: true,
  ignorePatterns: ['dist', '.eslintrc.cjs', '*.config.mjs', 'scripts/', 'jest.config.front.js'],
  overrides: [
    {
      files: ['**/*.ts', '**/*.tsx'],
      extends: ['eslint-config-custom/front/typescript'],
    },
    {
      // These files replace names of a package that they also export whole, which the rules reject
      files: ['src/index.ts', 'src/next/*.ts'],
      rules: {
        'import/export': 'off',
        'check-file/no-index': 'off',
      },
    },
    {
      files: ['**/*.test.*'],
      env: {
        jest: true,
      },
    },
  ],
};

module.exports = config;
