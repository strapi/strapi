// @ts-check

/** @type {import('eslint').Linter.Config} */
const config = {
  root: true,
  extends: ['eslint-config-custom/back'],
  rules: {
    // Private test workspace: every dependency is a devDependency.
    'node/no-unpublished-require': 'off',
    'import/no-extraneous-dependencies': ['error', { devDependencies: true }],
    // The shared lint config targets old Node versions; the repo requires Node >= 22.
    'node/no-unsupported-features/node-builtins': 'off',
    'node/no-unsupported-features/es-builtins': 'off',
    'node/no-unsupported-features/es-syntax': 'off',
  },
  ignorePatterns: [
    'node_modules/',
    '.eslintrc.cjs',
    'lint-staged.config.mjs',
    // The fixture application: copied to a temporary folder and type checked by run.cjs.
    'strict-off-parity/app/',
  ],
  overrides: [
    {
      // The runners are CommonJS scripts run by Node.js.
      files: ['**/*.cjs'],
      parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
    },
    {
      // TypeScript flags (`ts.TypeFlags`, `ts.TypeFormatFlags`…) are bit masks.
      files: ['strict-off-parity/run.cjs'],
      rules: { 'no-bitwise': 'off' },
    },
  ],
};

module.exports = config;
