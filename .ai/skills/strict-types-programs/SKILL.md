---
name: strict-types-programs
description: Use when changing a TypeScript type in a Strapi monorepo server package, `@strapi/types` or `@strapi/strapi`, when writing or reading an `IsStrict` / `Core.IsStrict` gate, when code compiles in `yarn test:ts` but fails in `yarn build` (or the reverse), when adding or fixing a type check or a fixture in `tests-next/types/`, or when `yarn test:types:strict-off`, `test:types:registries`, `test:types:example` or `test:types:contract-any` fails. Explains how strict types on and off check different things and which command catches what.
---

# Strict types on and off

## Read before you change a type or a type check

- [TypeScript guide](../../../docs/docs/contributing/05-typescript.md): "Strict mode in the monorepo", "Keeping types unchanged without strict mode" and "Verifying changes", with the fixture shape and what each strict-off check compares.
- [tests-next/README.md](../../../tests-next/README.md#type-checks), "Type checks": the folders of `tests-next/types/` and the script of each check.
- Registry declarations and lookups: the `package-server-contracts` skill.
- An API test that records the runtime value behind a type (`tests-next/api/tests/strict-types/`): the `test-suites` skill.

## Two programs compile the same source

| Program           | Config                                                                                                          | Strict types | What it checks                                                                                                         | Run                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Source check      | `server/tsconfig.json` (preset `packages/utils/tsconfig/server.json` loads `@strapi/types/strict`)              | on           | contracts, ties, strict lookups, `registries.test.ts`                                                                  | `node_modules/.bin/tsc -p <package>/server/tsconfig.json --noEmit` |
| Declaration build | `server/tsconfig.build.json` (extends `tsconfig/declarations.json`, which resets `types` to `["node", "jest"]`) | off          | that the code also compiles without strict types; emits the `dist/**/*.d.ts` that applications and other packages read | `yarn nx run <package-name>:build:types`                           |

`@strapi/types` runs both itself: `yarn workspace @strapi/types test:ts` compiles `tsconfig.json` and `tsconfig.strict-off.json` (with the `Equal` pins in `packages/core/types/tests/strict-off/`). `@strapi/core` `test:ts` also compiles a `tsconfig.strict-off.json`, for the type tests that hold only with strict types off (the `any` pin of `strapi.app`).

What differs between the two:

- Root lookups (`strapi.service()`, `controller()`, `middleware()`, `policy()`) take a type argument only with strict types on. In package code, cast the result to the contract its owner registers, with a comment (example in the `package-server-contracts` skill, "Consuming another package's contracts"). The guide's "Casts" section lists the accepted casts, test doubles included.
- `this` inside a tied member is the contract with strict types on, and the contract with `any` results without.
- An inferred type that contains a gate is emitted as its strict-off side.

So an error that shows in only one program is not noise: fix it in a way both programs accept.

## Gates

The gates are scripts of the `@strapi/tests-types` workspace (`tests-next/types/`); the root `test:types:*` scripts run them. They boot no app and read `dist/`: run `yarn build` first, and again after a change under `packages/`.

| Command                                   | Fails when                                                                                                                                                                                                                                                                                                            | In `yarn test:ts` |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `yarn test:types:registries`              | a published contract breaks for an application (both switch states, Bundler/Node/NodeNext, `tests-next/types/registries/fixtures/*`)                                                                                                                                                                                  | yes               |
| `yarn test:types:example`                 | `examples/strict-types` stops compiling with strict types on                                                                                                                                                                                                                                                          | yes               |
| `yarn test:types:contract-any`            | an application reads a new `any` in a registered contract (`NEW` / `GONE` / `NO REASON`)                                                                                                                                                                                                                              | yes               |
| `yarn test:types:strict-off --build-base` | without strict types, an exported `any` of the merge base with develop narrows, a type reached through `@strapi/strapi` / `@strapi/types` is removed or changed (additions pass), type generation writes other files, or a parity fixture (`registries/fixtures/parity-*.ts`) does not compile against the merge base | **no**            |

CI runs all four in the `typescript` job of `.github/workflows/tests.yml`. Once the merge base is built, each strict-off check also runs alone: `yarn test:types:strict-off:any`, `:surface`, `:typegen` and `:fixtures`.

## Rules

- Without strict types, `@strapi/strapi` and `@strapi/types` print as on develop, and no published type narrows.
- A type that must differ resolves both shapes from the switch. In `@strapi/types` and `@strapi/strapi`: `IsStrict extends false ? Legacy : Strict`, legacy copied verbatim from the previous release. In other packages: `Core.IsStrict extends true ? <strict> : <legacy>`, strict side from the contract, legacy side copied from the line you replace.
- Gate inside a published alias, not at its top: a top-level conditional prints under another name in the strict-off surface.
- Add an `Equal` pin in `packages/core/types/tests/strict-off/` for each new type that `IsStrict` gates.
- Types only: a type change does not change runtime behavior. Type from runtime evidence, not from a `@types/*` package or a guess.

## Verify

```bash
node_modules/.bin/tsc -p <package>/server/tsconfig.json --noEmit   # strict on
yarn build                                                          # strict off, and fills dist/
yarn test:ts                                                        # registries, example, contract-any
yarn test:types:strict-off --build-base                             # strict-off parity with the merge base
yarn workspace @strapi/tests-types lint                             # after a change in tests-next/types/ (--max-warnings=0)
```
