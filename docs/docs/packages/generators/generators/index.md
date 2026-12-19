---
title: '@strapi/generators'
sidebar_label: 'generators'
description: 'Code generators for Strapi APIs and plugins'
package: '@strapi/generators'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
---

## Purpose

Provides interactive and programmatic code generation for Strapi projects. Generates boilerplate for APIs, controllers, services, models, plugins, policies, and components. Strapi app developers use it via the CLI.

## Key concepts

- **Plop-based**: Uses Plop templating engine for code generation. See [index.ts](https://github.com/strapi/strapi/tree/develop/packages/generators/generators).
- **CLI and API**: `runCLI()` starts the interactive generator; `generate()` runs generators programmatically without user interaction.
- **Flags (non-interactive mode)**: `resolveAnswers(generator, flags, { dir })` turns the flags of `strapi generate <generator>` (type `GeneratorFlags`) into the answers the prompts give, with the same defaults. It never prompts. The validation differs from the prompts in two ways: a service name must also be a safe file name, and `--api` with an API that does not exist creates that API, where the prompts offer only existing APIs. A missing or invalid flag throws a `GeneratorError` that names the flag. An optional flag given with a blank value, for example `--plugin ""`, is an error, not the default. The CLI then calls `generate()` with `overwrite: false`, so it writes nothing if a file it adds already exists. The flag definitions for `--help` live in `packages/core/strapi/src/cli/commands/generate.ts`, because `@strapi/generators` loads only when the command runs. A test checks that they name the same generators as `GENERATOR_NAMES` and `plopfile.ts`.
- **Attributes**: `--attribute <spec>` is repeatable, one `name:type[:option]` spec for each attribute. The spec splits on its first two colons only. An enumeration lists its values after the second colon, separated by commas. A media attribute takes `single` or `multiple` (default). Each enumeration value must follow the rule Strapi applies when it starts: once normalised with `strings.toRegressedEnumValue`, it starts with a letter or `_`, and no two values are the same.
- **Flags with prompts**: `runCLI({ generator, flags, dir })` validates the flags first, then prompts only for the answers they leave out, then calls `generate()` with `overwrite: false`. Inquirer skips a question whose answer it receives. The content-type prompts are a function, so Plop's bypass cannot reach them: they take the pre-filled answers as a second argument, which Plop never passes. `--folder` is resolved once the kind is known. A singular or plural name worked out from `--name` is pre-filled only when it is valid, for example `pluralize('news')` is `news` again. Otherwise its prompt asks for it, with that name as the default.
- **Prompt mode**: `strapi generate` without answer flags prompts when the prompt mode is interactive. With answer flags, it does not prompt, unless `--interactive` is given: then it asks for the answers the flags leave out, and fails at once for a coding agent, in CI or without a terminal. In an interactive prompt mode, positional arguments without answer flags (for example `strapi generate migration add-x`) go to Plop as bypass answers, as before flags existed. Otherwise the positional arguments are read as flags, in the order of the prompts: `api <name> <is-plugin-api> [plugin]`, and `<name> <destination> [api or plugin]` for a controller, service, policy or middleware. A destination is a choice value or its index, as in Plop. An incomplete or unknown answer fails with an error that asks for flags, and a valid one logs a deprecation hint with the equivalent flags. Positional arguments with answer flags always fail. `resolvePromptMode` in `packages/core/strapi/src/cli/utils/prompt-mode.ts` uses the rules of create-strapi-app: `--non-interactive`, then `--interactive`, then a coding agent session (`STRAPI_AGENT` or a marker in `AGENT_SESSION_MARKERS`, such as `CLAUDECODE`), then CI, then a terminal on stdin and stdout. Keep the two copies the same: a test in `prompt-mode.test.ts` fails when the marker lists differ.
- **Safety**: `generate()` refuses a relative action path that resolves outside `dir/src`, and an absolute one (the migration generator) that resolves outside `dir`. The schema template writes `displayName` with the `json` helper, so quotes, backslashes and new lines stay valid JSON. The attribute names `__proto__`, `constructor` and `prototype` are rejected.
- **Generators**: api, controller, service, model, plugin, policy, and component templates. Customize with options and data.

## Related
