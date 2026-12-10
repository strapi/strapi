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
- **Flags (non-interactive mode)**: `resolveAnswers(generator, flags, { dir })` turns the flags of `strapi generate <generator>` into the answers the prompts give, with the same defaults. It never prompts. The validation differs from the prompts in two ways: a service name must also be a safe file name, and `--api` with an API that does not exist creates that API, where the prompts offer only existing APIs. A missing or invalid flag throws a `GeneratorError` that names the flag. The CLI then calls `generate()` with `overwrite: false`, so it writes nothing if a file it adds already exists. The flag definitions for `--help` live in `packages/core/strapi/src/cli/commands/generate.ts`, because `@strapi/generators` loads only when the command runs.
- **Prompt mode**: `strapi generate` prompts only when no answer flag is given and the prompt mode is interactive. In an interactive prompt mode, positional arguments without answer flags (for example `strapi generate migration add-x`) go to Plop as bypass answers, as before flags existed, and Plop prompts for any answer they leave out. Otherwise the generator cannot prompt, so one positional argument is used as `--name`, which is the first prompt of every generator, and a second one fails with an error that asks for flags. Positional arguments with answer flags always fail. `resolvePromptMode` in `packages/core/strapi/src/cli/utils/prompt-mode.ts` uses the rules of create-strapi-app: `--non-interactive`, then `--interactive`, then CI, then a terminal on stdin and stdout. Keep the two copies the same.
- **Generators**: api, controller, service, model, plugin, policy, and component templates. Customize with options and data.

## Related
