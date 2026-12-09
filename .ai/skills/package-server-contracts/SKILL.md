---
name: package-server-contracts
description: Use when adding or changing a service, controller, policy, middleware, or config contract or a permission action ID of a Strapi monorepo package, when a server package looks up another package, when a strict lookup resolves to `unknown`, when editing `server/src/types/` registry declarations or a `server/src/registries.ts` file, when changing `types` or `paths` in a server tsconfig, when changing an exported type of `@strapi/types` or `@strapi/strapi`, when gating a type with `IsStrict` or tying an implementation with `Core.Implements`, or when `test:types:strict-off` or `test:types:contract-any` fails.
---

# Package server contracts

Source of truth: [TypeScript guide](../../../docs/docs/contributing/05-typescript.md). Server packages type-check in strict mode: `packages/utils/tsconfig/server.json` loads only the switch, `@strapi/types/strict`. Their declarations build without it: how the two programs differ is in the `strict-types-programs` skill.

## Declaring a package's contracts

```ts
// server/src/types/index.ts
declare global {
  namespace Strapi {
    namespace Registries {
      interface PackageServices {
        'plugin::i18n.locales': ServiceContracts.LocaleService;
      }
    }
  }
}
```

- Declare in `PackageServices`, `PackageControllers`, `PackagePolicies`, `PackageMiddlewares`, or `PackageConfigs`. Policy and middleware registries are complete inventories: register every policy or middleware the package ships. `App*` registries belong to applications.
- Re-export from the server entry with `export type * from './types'`, and map `strapi-server` in `typesVersions` when the package has an `exports` map.
- Never augment `Strapi.Registries.Settings` in published source.
- Content-type schemas: declare the package's own in `PackageContentTypeSchemas` (`server/src/types/content-types.ts`), attributes wrapped in `Struct.WithSystemAttributes<uid, {...}>`. Never declare `AppContentTypeSchemas`: type generation writes it and its entry wins per UID. `examples/strict-types/checks/package-schemas.ts` (`yarn test:types:example`) fails on drift. Declare only content types the package registers whenever it is enabled, under every license; never declare models added with `strapi.get('models').add`.
- Check the implementation against its contract with an annotation or `satisfies`.
- One contract per UID. Conflicts fail with TS2717.
- A bundled package that registers contracts must also be imported by `packages/core/strapi/strict-types.d.ts`.
- License-gated contracts: wrap a gated entry in `Core.Licensed<'<feature>', Contract>` (`'licensed'` for any license), or `Core.LicensedExtension<CE, EE>` when the admin EE edition merges over a CE contract; never a bare `Contract | undefined`. Never declare `LicensedFeatures` or `Settings.licenses`: type generation writes them into the application's `strict.d.ts`. The package program sees `Contract | undefined`; EE-only code states the license locally (`NonNullable<…>` getter, `EnterpriseServices` type argument). Read "License-gated contracts" in `docs/docs/contributing/05-typescript.md`.
- Tag `@internal` the contract members only the package calls, and controller actions no route references.
- Controllers: contracts plus a `Controllers` map in `server/src/types/controllers.ts`; each controller object `satisfies Core.Implements<XController>` (keep develop's `Core.Controller` annotation if it has one); the runtime map `satisfies Controllers`; factories `satisfies Core.ControllerFactory<uid>`; routes `satisfies Core.RouterInputFor<Controllers, 'plugin::x'>` on a variable annotated with the type develop infers.
- Permission actions: declare the action IDs you register in `PermissionActions` (computed ID, value `true`), next to your other registry declarations. Write the action list `as const`, pass it straight to `registerMany`, and compare it with ``Core.Assert<Core.SameNames<Core.PermissionActionId<(typeof actions)[number]>, Extract<Core.RegisteredPermissionAction, `plugin::x.${string}`>>>``. Keep the strict-off type of an already published list: `satisfies` behind `Core.IsStrict` instead of `as const` (guide, "Permission action contracts"). Name action IDs in route configs as literals. EE-gated IDs get a JSDoc line naming the feature.
- Config: the input type (what `config/*.ts` contains) lives in `@strapi/types` (`Core.Config.*`). The resolved contract (`ResolvedConfig.<Name>`, loader defaults required) lives in the package that applies the defaults and is what `PackageConfigs` registers. JSDoc on each links to the other. Core namespaces: one file each in `packages/core/core/src/types/config/`.

## Consuming another package's contracts

A package's own contracts come from its `src/`. Contracts of other packages come from `server/src/registries.ts`:

```ts
// Contracts of the packages this package looks up. Each import must be a declared dependency.
import type {} from '@strapi/admin/strapi-server';
```

- A lookup of another package resolves to `unknown` with strict types: add that package's `strapi-server` import to `registries.ts`. Do not add a type argument or a cast to work around it.
- Without strict types (the declaration build), a root lookup is untyped. Cast it to the contract its owner registers, with a comment, where you write the lookup:

  ```ts
  // Root lookups are untyped without strict types: bind the result to the owner's contract.
  const contentTypes = strapi.service(
    'plugin::content-manager.content-types'
  ) as Strapi.Registries.PackageServices['plugin::content-manager.content-types'];
  ```

  Not `Core.ServiceFor<uid>`: it is `Core.Service` without strict types. Details and TS2742: guide, "Casts".

- Import only packages in `dependencies` or `peerDependencies`. Oxlint rule `strapi-registries/declared-dependencies` enforces it. If the package is missing, declare it first.
- `packages/core/*` imports each provider's `strapi-server` entry. `packages/plugins/*` that depend on `@strapi/strapi` may import `@strapi/strapi/strict-types`.
- Keep `registries.ts` a `.ts` file. A `.d.ts` file hides TS2307 under `skipLibCheck`, and the registry becomes silently empty.
- Never add `@strapi/strapi/strict-types` to a shared tsconfig preset, and never map a package's own `strapi-server` with `paths`. Both make a package read its own `dist/` (TS5055) or depend on packages Nx does not build first.

## Rules

- Types only: no runtime change. A correct type that needs a JavaScript change waits for its own fix PR.
- Type from runtime evidence (a test or a recorded run), not from a `@types/*` package or a guess.
- No `as unknown as`, `@ts-expect-error` or `!` to silence a strict error. Accepted casts, each with a comment: guide, "Casts".
- Without strict types, nothing published narrows; `@strapi/strapi` and `@strapi/types` print as on develop.

## Verify

```bash
node_modules/.bin/tsc -p <package>/server/tsconfig.json --noEmit
node_modules/.bin/oxlint --format json --config packages/utils/oxlint-config/oxlint.config.ts <package>/server/src/registries.ts
yarn build                                # the type gates below read dist/
yarn test:types:registries
yarn test:types:contract-any              # NEW / GONE / NO REASON
yarn test:types:strict-off --build-base   # fails when a strict-off type of the merge base narrows or changes
```
