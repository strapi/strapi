const typescriptConfig = require('eslint-config-custom/back/typescript');

module.exports = {
  // The program loads `policies-loose.ts` in its place, so the lint program cannot parse it.
  ignorePatterns: ['fixtures/policies-loose.d.ts'],
  overrides: [
    {
      files: ['fixtures/**/*.ts'],
      extends: ['eslint-config-custom/back/typescript'],
      parserOptions: {
        tsconfigRootDir: __dirname,
        project: './tsconfig.eslint.json',
        sourceType: 'module',
      },
      rules: {
        // Consumer fixtures intentionally import packages provided by the workspace installation.
        'node/no-extraneous-import': 'off',
        'node/no-unpublished-import': 'off',
        'import/no-extraneous-dependencies': ['error', { devDependencies: true }],
        // The fixtures are compiled, never run. They read values for their types only:
        // `void value;`, and a bare `value.key;` under `@ts-expect-error`.
        'no-void': 'off',
        '@typescript-eslint/no-unused-expressions': 'off',
        // Stub implementations
        '@typescript-eslint/no-empty-function': 'off',
        // Type assertions: `type _Name = Expect<Equal<…>>`
        '@typescript-eslint/no-unused-vars': ['error', { varsIgnorePattern: '^_' }],
        '@typescript-eslint/naming-convention': [
          ...typescriptConfig.rules['@typescript-eslint/naming-convention'],
          { selector: 'typeAlias', filter: { regex: '^_', match: true }, format: null },
        ],
      },
    },
  ],
};
