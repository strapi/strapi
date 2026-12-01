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
- **Type checking**: The preset does not type-check tests, so `expectTypeOf` assertions run as no-ops, and most packages' tsconfigs exclude `__tests__`, so `tsc` doesn't check them either. A package opts in with two settings: `test.typecheck.include` in its `vitest.config.ts`, and a test tsconfig with `"exclude": []` so it covers the `*.vitest.test.ts` files, as [`@strapi/utils`](https://github.com/strapi/strapi/blob/develop/packages/core/utils/vitest.config.ts) does. A wrong type assertion then fails `yarn test:unit:vitest`.
- **Peer dependency**: Requires `vitest >= 4.0.0` in the consumer's environment.
- **Used by**: Internal packages in the monorepo reference this in their vitest configs.

## Related

- [Testing](../../../contributing/03-testing/index.md): unit test execution.
