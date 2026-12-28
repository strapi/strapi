---
title: 'create-strapi-app'
sidebar_label: 'create-strapi-app'
description: 'CLI to scaffold a new Strapi project'
package: 'create-strapi-app'
status: draft
review_notes:
  - Written from the package source on develop. It needs a maintainer review.
  - Prompt mode rule 3 (agent sessions) and the split between `AGENT_SESSION_MARKERS` and the weak `@vercel/detect-agent` markers were added in #29133. Check them against `src/utils/invocation.ts`.
---

## Purpose

Provides the official CLI for Strapi app developers to create new Strapi projects. Available via `yarn create strapi-app` or `npx create-strapi-app`. Handles project initialization and prompts for configuration.

## Key concepts

- **Entry point**: `run()` function processes CLI arguments and guides project creation. See [index.ts](https://github.com/strapi/strapi/tree/develop/packages/cli/create-strapi-app).
- **Interactive prompts**: `prompts.ts` asks for the project directory, the language, the example app, git initialization, and dependency installation. `utils/database.ts` asks for the database. The CLI skips the prompts with `--non-interactive`, when a coding agent runs it, in CI, or without a terminal, unless you pass `--interactive`. See [Prompt mode](#prompt-mode).
- **No Cloud login**: The CLI does not ask the user to log in to Strapi Cloud. It accepts `--skip-cloud` as a hidden flag that does nothing, so old scripts keep working.

## Prompt mode

`resolvePromptMode()` in `src/utils/invocation.ts` decides whether the CLI shows prompts. The CLI uses the first rule that matches:

1. `--non-interactive`: the CLI shows no prompts.
2. `--interactive`: the CLI does not switch to non-interactive mode, also for a coding agent, in CI or without a terminal. Each prompt opens its own readline, so the first prompt reads all of a piped stdin. You cannot pipe several answers at once: send each answer after its prompt shows. Other flags still apply: `--quickstart` still skips the prompts, and a flag such as `--typescript` still answers its prompt.
3. A coding agent session, which `detectInvocation()` returns as `agentSession`: the CLI shows no prompts. Some agents run commands in a pseudo-terminal (a terminal that a program emulates) without setting `CI`, so rules 4 and 5 do not match for them, and the prompts block the agent. `agentSession` is `true` for `--agent`, for `STRAPI_AGENT`, and for the markers in `AGENT_SESSION_MARKERS`, such as `CLAUDECODE`, `CURSOR_AGENT` and `CODEX_SANDBOX`. These markers are only in the shells where an agent runs commands. `@vercel/detect-agent` also reads markers that a person's terminal sets: `CURSOR_TRACE_ID` (every Cursor integrated terminal), `REPL_ID` (every Replit shell), the `COPILOT_*` settings and the `/opt/.devin` file. These markers give `invocation: 'agent'` for telemetry, but the CLI still shows the prompts.
4. A CI environment, which `ci-info` detects: the CLI shows no prompts, because nobody answers them.
5. No terminal on stdin or on stdout: the CLI shows no prompts.

If you use both flags, the CLI stops with an error. When rule 3, 4 or 5 matches, the CLI logs the reason and runs as if you used `--non-interactive`. In this mode, you must give the project directory as an argument.

In non-interactive mode, the CLI uses your flags. For each option that you do not give, it uses the default value:

- SQLite as the database.
- TypeScript as the language, unless you pass `--template`.
- No example app.
- Install the dependencies.
- Initialize a git repository.

If you pipe the output at a terminal, rule 5 also matches. For example, `npx create-strapi my-app | tee log` runs without prompts, because stdout is not a terminal.

When you pass `--template`, the CLI does not add `typescript` or `@types/*` dependencies. The template's own `package.json` gives the TypeScript dependency versions. This is the same in interactive and non-interactive mode. Without `--template`, the CLI adds these dependencies only for a TypeScript project.

`run()` calls `detectInvocation()` before `resolvePromptMode()` and passes it `agentSession`. Both functions read the same CI and terminal facts from `readEnvironment()`. The two results can still differ. For example, `--interactive` in CI gives `ci` and the prompts, and an agent with `--interactive` gives `agent` and the prompts.

## Admin user

The CLI never asks for the admin user. By default, it creates the project with no admin user.

To create a super admin, pass `--admin-email` and `--admin-password`. Instead of `--admin-password`, you can set the `STRAPI_INITIAL_ADMIN_PASSWORD` environment variable, which keeps the password out of the process list and out of the package manager logs. Package managers can write their command line to a log file: npm, which runs `npx` and `npm create`, keeps a debug log of each run in `~/.npm/_logs`, with every argument, so a password given with `--admin-password` is in that file. The `--help` text says so and recommends the variable. The variable keeps the password out of the shell history only if you set the variable without typing the value, for example from a secrets manager. `STRAPI_INITIAL_ADMIN_PASSWORD=… npx create-strapi …` and `export STRAPI_INITIAL_ADMIN_PASSWORD=…` both go in the history. If you pass both, `--admin-password` wins. If `--admin-password` is missing, the CLI reads the variable. An empty `--admin-password=` does not fall back to the variable: it fails the password rules. `--admin-firstname` is optional, and its default value is `Admin`.

`admin:create-user --password-stdin` removes one line break (`\n` or `\r\n`) at the end of the password. The CLI checks the rules on the password without this line break, but it sends the password to stdin as it was given. The line break is therefore removed once, and both processes check the same value, which is the value that is stored. A password read from a file that ends with a newline passes or fails in both places. If the CLI sent the password without the line break, `admin:create-user` would remove a second one, and the two processes would check different values.

After the one line break is removed, both processes reject a password that still holds a line break (`\r` or `\n`). The login form removes line breaks, so an admin created with one could not log in. For example, `Secret1` with two line breaks fails, and so does `Secret12\r`, which `$(cat file)` keeps from a file with CRLF line endings. Other characters, such as a tab, are accepted, as `admin:create-user --password` accepted them before `--password-stdin` existed.

The variable name must not start with `STRAPI_ADMIN_`. `getStrapiAdminEnvVars()` in `@strapi/strapi` copies every `STRAPI_ADMIN_*` variable into the admin panel bundle. With such a name, a later `strapi develop` in the same shell puts the password in the browser code. `STRAPI_TRANSFER_TOKEN` follows the same rule.

`utils/admin-command.ts` checks the values before the CLI creates the project folder. It uses the same password rules as `strapi admin:create-user`, and a copy of the `EMAIL_REGEX` pattern from `@strapi/utils`. A test checks that the copy stays identical. The CLI stops with an error in these cases:

- A value is not correct. An empty `--admin-email=`, for example `--admin-email "$ADMIN_EMAIL"` with the variable unset, is not correct.
- `--admin-email` has no password, from the flag or from the environment.
- `--admin-password` or `--admin-firstname` has no `--admin-email`.
- You use the admin flags with `--no-install`, or you answer "no" to the install prompt. The admin flags need the dependencies.

`STRAPI_INITIAL_ADMIN_PASSWORD` alone does not ask for an admin user. If the variable stays set in a shell, other runs still work.

`readAdminOptions()` reads the flags, then removes `STRAPI_INITIAL_ADMIN_PASSWORD` from `process.env` of the CLI. The password stays only on `scope.admin`. The install scripts, the seed and `develop` do not inherit it. The variable in your shell does not change.

After the install and the seed, the CLI runs `strapi admin:create-user` in the project. `resolveStrapiBin()` finds the `strapi` binary of the `@strapi/strapi` package installed in the project, and the CLI runs it with Node. It does not use npx, yarn or pnpm. With yarn or pnpm, `strapi` runs the `strapi` script of the template when the template has one. Such a script can exit with code 0 without creating the admin, and the CLI would then report an admin that does not exist. Node gets the arguments without a shell on every platform, so a `"` or a `&` in a value cannot run a command. The email and the first name go as flags, so the command does not prompt. The password goes on stdin with `--password-stdin`, so it is never in the command arguments or in the environment. stdin ends after the password, so nothing can wait for an answer. `admin:create-user` does not read `STRAPI_INITIAL_ADMIN_PASSWORD`. If it did, a variable left set in a shell would turn a run without a password into an active super admin instead of an invite.

If `@strapi/strapi` is not installed in the project, or the command fails, the CLI keeps the project and logs why. If `@strapi/strapi` is not installed, no command runs, and the CLI logs that the package is not installed. If the command does not start, the CLI logs the spawn error (for example `ENOENT`). If the command fails, the CLI logs the first output line that looks like an error. If no line looks like an error, it logs the last line that is not a stack frame. It also logs the command to run again, with the email and first name filled in and a placeholder for the password (see the next paragraph). It does not log "No admin user yet.", and it does not start the app. The CLI then exits with code 1, because the run did not create the admin user that you asked for.

Without an admin user, the CLI logs "No admin user yet." and the exact `admin:create-user` command, with quoted placeholders. `getCreateAdminCommandTemplate()` builds it. The command takes the email and the first name as flags, and the password on stdin with `--password-stdin`, so it works without a terminal and the password is never an argument. With yarn and pnpm, `strapi` runs the `strapi` script of the template, and the package manager prints the command line of the script, so an argument would be printed back. On macOS and Linux, the command is `printf '%s' '<password>' | <command> --firstname='<first name>' --email='<email>' --password-stdin`. The quotes are single quotes, so sh, bash and zsh do not expand `$` or `!` in a value typed between them. On Windows, the command is written for PowerShell: `$OutputEncoding = [System.Text.UTF8Encoding]::new($false); '<password>' | <command> --firstname '<first name>' --email '<email>' --password-stdin`. In arguments, PowerShell keeps every character between single quotes. It also reads U+2018, U+2019, U+201A and U+201B as single quotes, so the CLI writes each of them, and `'`, twice in a value. What PowerShell pipes to a program is encoded with `$OutputEncoding`, which is US-ASCII by default in Windows PowerShell 5.1, so a non-ASCII password would be changed on stdin. The command first sets it to UTF-8 without a byte order mark. `admin:create-user` also removes a byte order mark at the start of stdin. cmd.exe keeps single quotes as part of the value, so the CLI says to run the command in PowerShell. With npm, the command is `npx --no strapi`: `--no` makes npx run only the `strapi` binary of the project. Without it, when the project has no `strapi` binary, for example before its dependencies are installed, npx installs and runs the `strapi` package of the registry, which is not the Strapi CLI of the project. When the dependencies are not installed (`--no-install`, or "no" at the install prompt), the CLI says to install them first, with the install command of the package manager. The CLI also says that, on a terminal, the command with no options asks for each value, which keeps the password out of the shell history. When the invocation is not `human`, it also tells AI agents to ask the developer for the values and not to invent them.

## Telemetry

The CLI sends project-creation events through `src/utils/usage.ts`. Each event carries `invocation` and `agentName` in `eventProperties`.

`src/utils/invocation.ts` sets these two values. `invocation` is one of `agent`, `ci`, `human`, or `unknown`. The CLI uses the first signal that matches:

1. The `--agent <name>` flag, or the `STRAPI_AGENT` environment variable. The flag wins. An empty value does not count.
2. Environment markers that coding agents set. The `@vercel/detect-agent` package reads them. Some of these markers are also in a person's terminal: see the weak markers in [Prompt mode](#prompt-mode) rule 3.
3. If no agent signal is present, a CI environment, which the `ci-info` package detects. An agent signal still wins in CI.
4. A terminal on both stdin and stdout means `human`. Without a terminal, the value is `unknown`, because a missing terminal alone does not prove that an agent ran the command.

`agentName` is `null` unless `invocation` is `agent`. The CLI never sends free text from the environment. It maps each name to a fixed list, and it sends `other` for a name that is not on the list. It sends `claude-code` for both `claude` and `claude-code`, and it ignores any version suffix, as in `claude-code_2-1-301_agent`.

If `STRAPI_TELEMETRY_DISABLED` is `1` or `true`, the CLI sends no events. The check is not case-sensitive. It uses the same values as `@strapi/core`. Before this check existed, create-strapi-app ignored this variable.

## Related

- [Testing](../../../contributing/03-testing/index.md): CLI test infrastructure.
