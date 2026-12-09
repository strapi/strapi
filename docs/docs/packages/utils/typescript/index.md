---
title: '@strapi/typescript-utils'
sidebar_label: 'typescript'
description: 'TypeScript support utilities for Strapi applications'
package: '@strapi/typescript-utils'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
---

## Purpose

Provides TypeScript compilation utilities and code generators for Strapi. Used internally by the Strapi CLI to compile TypeScript projects and generate boilerplate code for APIs, controllers, services, and content types.

## Key concepts

- **Compiler interface**: `compile()` function compiles TypeScript in a source directory using detected tsconfig. Supports configurable compiler options. See [compile.ts](https://github.com/strapi/strapi/tree/develop/packages/utils/typescript).
- **Compilers**: Basic TypeScript compiler and common utilities for handling configuration, paths, and diagnostics.
- **Generators**: Templates and utilities to scaffold API routes, controllers, services, models, components, and content types.

## Attribute modifiers

The schema generators (`src/generators/common/models/attributes.ts`) write each attribute as its base type, such as `Schema.Attribute.String`, intersected with one modifier per schema option: `Required`, `Private`, `Unique`, `Configurable`, `CustomField`, `SetPluginOptions`, `SetMinMax`, `SetMinMaxLength` and `DefaultTo`. `DefaultTo` is written only for a literal default: a function or `null` default writes nothing.

`@strapi/types` reads these modifiers. `Required` and `DefaultTo` decide which keys the strict Document Service write inputs require (see [document write path](../../../architecture/05-document-write-path.md#validation)).

With `typescript.strictTypes`, the generators also write `Schema.Attribute.Conditional` on an attribute with a `conditions.visible` rule. A hidden field skips validation, so the strict write inputs make a conditional attribute optional and nullable. With strict types, each attribute also gets a JSDoc line with its write rule when it has one, for example ``Required when published. `null` only in drafts.`` (`getAttributeWriteRule`). A component is not published itself, so its fields say `Required when the parent is published`. Editors show it on the input keys of the Document Service. Without strict types, the generators write no strict-only modifier and no comment, and generated files stay as in previous releases. Unit tests in `src/__tests__/generators/schemas/` check both outputs.

## Licensed attributes

With `typescript.strictTypes`, the content-types generator leaves out the attributes a package adds only when the license that verifies at boot lists a feature (`LICENSED_ATTRIBUTES`: the review workflows `strapi_stage` and `strapi_assignee`), so generated schemas do not depend on the license type generation boots with. `@strapi/types` adds them from `typescript.licensedFeatures` (`Strapi.Registries.LicensedContentTypeAttributes`). Without strict types, generated schemas keep the attributes of the boot license, as in previous releases. Application attributes cannot use these names: the `strapi` prefix is reserved.

## Strict opt-in

With `typescript.strictTypes`, the strict generator (`src/generators/strict/`) writes `strict.d.ts`: the import of `@strapi/strapi/strict-types`, and the application's license scope, `Settings.licenses: 'declared'` and a `LicensedFeatures` entry per name of `typescript.licensedFeatures`. It does not check the names: `Core.Config.TypeScript` types the key. A value that is not an array of strings fails the generation.

With `typescript.strictTypes`, the plugins generator (`src/generators/plugins/`) writes `plugins.d.ts`, which imports the server declaration of each enabled plugin. A plugin declaration that imports `@strapi/strapi/strict-types` or augments `Strapi.Registries.Settings` turns strict types on for every application that loads it, so the generator logs one warning per such plugin and still imports it (`inspectDeclaration`). It reads the entry declaration and the declarations inside the plugin directory that the entry imports or re-exports by a relative path, such as `export * from './types'`, following their own relative imports in turn. A file other than the entry is named in the warning, for example `(in dist/server/types/index.d.ts)`. It does not read the declarations of other packages, nor files referenced by `/// <reference path>`. The same walk (`inspectDeclaration`) collects the relative imports that the application's compiler options cannot resolve, or resolve only to a JavaScript file (with `allowJs`, an import whose declaration is missing resolves to the `.js` file, which declares no contract), and the generator logs one warning per plugin that names each declaration, relative to the application, and its missing imports: the contracts those modules declare are missing, so their lookups read as `unknown`. A plugin built with `@strapi/sdk-plugin` 6.0.1 publishes only its entry declaration, for example. The generated import does not change. Plugin type generation runs only with strict types on, so a strict-off application that installs such a plugin is not warned.

With `typescript.strictTypes`, the content-types and components generators write two registry blocks in `contentTypes.d.ts` and `components.d.ts`: the global `Strapi.Registries` block (`AppContentTypeSchemas`, `ComponentSchemas`), which strict programs read, then the `Public` augmentation of `@strapi/strapi` (`ContentTypeSchemas`, `ComponentSchemas`), the block written without strict types. Strict programs ignore `Public`. A program that loads the schema files without `strict.d.ts`, such as a frontend, a types-only package, or an application tsconfig that excludes `types/generated`, reads `Public` and types the schemas as with strict types off. Both blocks list the same UIDs and interfaces; with strict types, the interfaces leave out the licensed attributes (see [licensed attributes](#licensed-attributes)).

With `typescript.strictTypes`, `generate` then checks that the application program loads the strict files it wrote (`strict.d.ts`, `plugins.d.ts` and the `.ts` registries). `findStrictArtifactsOutsideProgram` (`src/generators/strict/program.ts`) parses the tsconfig, else the jsconfig, that TypeScript reads for the application, and lists the files that exist and are missing from its root files; `formatStrictProgramWarning` turns the result into one warning that names the config and the files. The generation logs it and still writes every file: such a program type-checks without strict types, with no error to tell. The check is skipped when there is no config, when the config has errors, and when it is solution-style (no files, only `references`). It reads only the root files, so a strict file that a root file imports is still reported. Both helpers are exported from `generators`. `generate` takes an `onWarning` callback, called with each warning the generation logs (this one, the license mismatch of the strict generator, the plugins generator warnings, a file written unformatted), also with a silent logger, for a command that runs the generation silently and prints them with its own logger: with strict types on, `strapi develop` (`generateTypesSilently`, `packages/core/strapi/src/cli/utils/typescript-artifacts.ts`) prints each once per generation, at warn level, after the "Generating types" spinner, in place of its one line that names the files written unformatted. `strapi ts:generate-types` runs the generation with its logger, so `generate` prints them, except with `--silent`. `strapi build` and `strapi start` do not generate types.

A file that does not exist is not listed: a failed generation writes no file, and the config is not why the program lacks it. When the generation stops on an error, `generate` logs it and rejects, as without strict types, also when it cannot remove the file of a disabled artifact. With strict types on, `generateTypesSilently` rejects with the reason and says that strict types are not active, and `strapi develop` logs that at error level, with a failed "Generating types" spinner. The server still starts.

The generators format their output with the project's Prettier config (`format`, `src/generators/utils.ts`). A Prettier plugin may throw on syntax that only the strict files use: `@trivago/prettier-plugin-sort-imports` 5.2.2 throws on `typeof import('./x.js')`. The strict generators (services, controllers, policies, middlewares, plugins and strict) format through `formatGeneratedFile` (`src/generators/common/format.ts`): when formatting throws, the file is written unformatted, with one warning that names it and the formatter error. The content-types and components generators do the same through `formatOrWarn` (`src/generators/utils.ts`), with its own warning. Each generator reports whether it wrote its file formatted (`formatted`, `GeneratorReport`).

## Application contracts

With `typescript.strictTypes`, the services generator (`src/generators/services/`) registers each `api::*` service in `Strapi.Registries.AppServices`. When the service module exports a type named `ServiceContract`, the generator registers that type. The controllers generator does the same with `ControllerContract` in `AppControllers`. Otherwise it registers the type that the default export provides (see [public registries](../../core/types/type-system/02-concepts/03-public-registry.mdx)), and lists the uid in `Strapi.Registries.InferredServices` or `InferredControllers`, with the value `true`. `Core.ServiceFactory` and `Core.ControllerFactory` reject those uids: the registered type is read from the factory, so checking the factory against it would be circular. The marker interface is not emitted when no uid needs it.

`scanSources` (`src/generators/common/sources.ts`) parses once, with `ts.createSourceFile`, the file TypeScript reads for the import of each source (`typesFileOf`), without a type checker, and the generators read only its top-level statements. A program would need the application's tsconfig and its whole dependency graph, and type generation runs on every `strapi develop` start. A source that cannot be read logs a warning, so the generation does not stop: a TypeScript source registers the type its import provides, a JS source `unknown`.

The file read for a source (`typesFileOf`):

- a `.ts` source: the source itself;
- a `.js` source: a sibling `<name>.d.ts`, which the import resolves to first, with or without `allowJs`;
- else the `.js` source itself, parsed as JavaScript, when the application's tsconfig, else its jsconfig, enables `allowJs`: TypeScript infers the type of its module, JSDoc included;
- else none: the import does not resolve (an error type, which no conditional type maps to `unknown`), and the source registers `unknown` without an import.

`generate()` reads `allowJs` once, with `ts.getParsedCommandLineOfConfigFile` on the application's `tsconfig.json`, else its `jsconfig.json` (`getConfigPath(appDir)`, then with `filename: 'jsconfig.json'`), the order of the TypeScript language service, and only when one of the four application module artifacts is enabled. A JavaScript application has a jsconfig and no tsconfig: the `create-strapi-app` JavaScript templates ship one with `allowJs` and `checkJs`, and TypeScript enables `allowJs` by default in a jsconfig. It is `false` without either file and when the file has errors. Only this lookup reads the jsconfig: `isUsingTypeScript` and the compilation still look for a tsconfig alone, so a JavaScript application is not compiled. It does not use `resolveConfigOptions`, which exits the process on tsconfig errors. In a TypeScript application, a JS source only reaches `dist`, and so the registries the generators filter on, with `allowJs`.

The scan gives each source a module shape (`ModuleShape`), which decides how the services, controllers, policies and middlewares generators import it (`moduleTypeOf`):

- `default`, an ECMAScript module with a default export, and `no-default`, one without: `typeof import('<source>')`. Services and controllers without a default export resolve to `unknown`. Policies and middlewares without one are left out of their registry (`omitSourcesWithoutDefault`), with an info message that names the file: runtime registers `undefined` for them, so a reference fails at startup, but such a file is most often a helper that a policy or middleware imports.
- `export-equals`, a TypeScript `export =`: `{ default: typeof import('<source>') }`, the value `importDefault` (`@strapi/utils`) returns for the compiled module.
- `commonjs`, a file without `import` or `export`, or one that assigns `module.exports`: `unknown`, without an import. TypeScript does not type `module.exports` in a `.ts` file, and importing a file without ECMAScript module syntax fails with TS2306 in the generated file, which stops the `strapi develop` compilation (`noEmitOnError`). A `.js` file read with `allowJs` is the exception: without ECMAScript module syntax and with a top-level `module.exports = …`, `module.exports.<name> = …` or `exports.<name> = …`, TypeScript types its exports, and the generators import it as `{ default: typeof import('<source>') }`, like `export =`. A `.js` file that mixes both syntaxes, or assigns its exports only in a nested block, registers `unknown`.

A JS source typed from a sibling `.d.ts` takes the shape of the declaration file. `omitSourcesWithoutDefault` keeps it even when that shape is `no-default`: the JS module may be CommonJS, which registers its exports object.

`findTypeExports` reads the contract export from the same statements: `export type`, `export interface` and export specifiers. A generic declaration counts only with a default for each type parameter, since the generated file references it without type arguments (TS2314). An export specifier without `from` is checked against the top-level declaration it names (`typeExportOf`): a type alias, an interface or a class follows the same rule, an enum counts, and a variable or a function only is skipped with a warning (TS2694). An imported binding and a re-export from another module are not followed and count. The cost is that `export *` is not followed.

`toImportSpecifier` (same file) writes the import of each source relative to `types/generated`, with the extension of the compiled file (`.ts` → `.js`). ECMAScript module applications resolved with `NodeNext` need it (TS2835), and the other module resolutions map it back to the source. `yarn test:types:registries` compiles the four generated files in CommonJS applications with Node, Bundler and NodeNext resolution, and in an ECMAScript module application with NodeNext.

## Related
