---
title: 'vitest-config'
sidebar_label: 'vitest-config'
description: 'Shared Vitest configuration for Strapi unit tests'
package: 'vitest-config'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
---

## Purpose

Provides a reusable Vitest configuration for the Strapi monorepo unit tests. Internal tooling only; not published for external use.

## Key concepts

- **Unit test preset**: Exports `unitPreset` from `vitest-config/presets/unit`. Merge it with package-specific `defineConfig()`. See [README](https://github.com/strapi/strapi/blob/develop/packages/utils/vitest-config/README.md).
- **Type checking**: The preset does not type-check tests, so `expectTypeOf` assertions run as no-ops, and some packages' tsconfigs, such as `@strapi/utils`'s, exclude `__tests__`, so `tsc` doesn't check them either. A package opts in as [`@strapi/utils`](https://github.com/strapi/strapi/blob/develop/packages/core/utils/vitest.config.ts) does. A wrong type assertion then fails `yarn test:unit:vitest`. See [Opting in to type checking](#opting-in-to-type-checking).
- **Peer dependency**: Requires `vitest >= 4.0.0` in the consumer's environment.
- **Used by**: Internal packages in the monorepo reference this in their vitest configs.

## Opting in to type checking

Vitest 4 leaves `test.typecheck.enabled` at `false`, and setting `include` alone does not turn it on. Without `test.typecheck.tsconfig`, the check reads the package's `tsconfig.json`, which may exclude the tests. Set all three options in `vitest.config.ts`:

```ts
export default mergeConfig(
  unitPreset,
  defineConfig({
    test: {
      root: __dirname,
      typecheck: {
        enabled: true,
        tsconfig: './tsconfig.vitest.json',
        include: ['**/*.vitest.test.ts'],
      },
    },
  })
);
```

Then add a `tsconfig.vitest.json` that covers the test files and resets `exclude`:

```json
{
  "extends": "./tsconfig.json",
  "include": ["src/globals.d.ts", "src/**/*.vitest.test.ts"],
  "exclude": []
}
```

## Related

- [Testing](../../../contributing/03-testing/index.md): unit test execution.
