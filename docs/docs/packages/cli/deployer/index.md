---
title: '@strapi/deployer'
sidebar_label: 'deployer'
description: 'The strapi dep commands: zero-downtime deploys to your own servers over SSH, modelled on Deployer.'
package: '@strapi/deployer'
status: draft
review_notes:
  - Written with the core engine, the commands, the Strapi recipe and the provision recipe. Check the provision steps against a real server before you remove the status.
---

## Purpose

`@strapi/deployer` deploys a Strapi project to servers that the user runs. It copies the model of [Deployer](https://deployer.org): hosts, tasks, hooks, a release directory per deploy, a `current` symlink, rollback, a deploy lock and shared files. The commands run as `strapi dep <task>`, like Deployer's `dep <task>`.

The package is optional. `@strapi/strapi` does not depend on it. A project installs it, and the `strapi` CLI then shows the `dep` group. The package is released with every Strapi release, at the same version.

## How the strapi CLI loads it

[`src/cli/commands/deployer.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/strapi/src/cli/commands/deployer.ts) in `@strapi/strapi` resolves `@strapi/deployer` from the project folder with `createRequire`. Three cases are possible:

- The package is missing. The loader adds nothing.
- The major version differs from `@strapi/strapi`. The loader logs a warning and adds nothing.
- The package is present and the major version matches. The loader calls `buildStrapiDeployerCommands({ command, ctx, argv })`.

`@strapi/strapi` lists the package as an optional peer dependency. The loader is the last entry in `src/cli/commands/index.ts`.

[`src/cli.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/cli.ts) always adds the `dep` group with `init`. The deploy file runs user code. If `argv[2]` is `dep`, `src/cli.ts` loads the deploy file. Otherwise it does not. Other commands, such as `strapi develop`, do not load it. The group is not top-level because `strapi deploy` is an alias of `cloud:deploy`.

## Key concepts

- Deployer state: [`deployer.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/deployer.ts) holds the global config, hosts, tasks, fail hooks and CLI input. The instance lives on `globalThis`, because the deploy file and the CLI can load the package through different entry points.
- Run context: an `AsyncLocalStorage` holds the host of the running task. The API functions (`run`, `cd`, `get`, `set`, `test`, `upload`) read the host from it. Hosts run in parallel in one process, so this replaces Deployer's worker processes.
- Config: [`config/config.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/config/config.ts) has two layers: the global config, and one config per host. A function value is lazy. It runs the first time a host reads it, and the result is stored on that host. `get()` and `parse()` are async, because lazy values run commands on the host. `{{name}}` in a string is replaced with the value of the option `name`.
- Tasks: a task has a body or a list of task names (a group). `before`, `after` and `fail` attach hooks. [`ScriptManager`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/task/script-manager.ts) flattens a task into the ordered list to run. A task appears once in the list.
- Executor: [`Master`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/executor/master.ts) runs one task on all selected hosts before the next task starts, with at most `--limit` hosts at a time. When a task fails, it runs the fail hook of that task or of the command. A `GracefulShutdownError` stops the run without fail hooks. The deploy lock uses it, so a failed deploy does not remove the lock of another deploy. After a graceful stop, the executor runs the tasks in `deployer.cleanupOnStop` on every host. The common recipe adds `deploy:unlock_if_held` to it, so a deploy that finds a lock on one host removes the locks it took on the other hosts. An inline hook (a function, not a task name) becomes a hidden task with a numbered name, so two inline hooks on one task both run. `invoke()` restores the working directory after the invoked task. On Linux and macOS each command runs in its own process group, so a timeout stops the programs that the command started too.
- SSH: [`ssh/ssh.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/ssh/ssh.ts) starts the system `ssh` binary with `ControlMaster` multiplexing. It writes the command to the stdin of `bash -ls` on the host. A login shell reads the profile, so `node` from nvm or fnm is on the `PATH`. `upload` and `download` use `rsync` with the same SSH options. A `localhost()` host runs `bash -s` on this machine.
- Loader: [`loader/load.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/loader/load.ts) loads `deploy.ts`, `deploy.js`, `deploy.mjs`, `deploy.cjs`, `deploy.yaml` or `deploy.yml`. It loads scripts with `esbuild-register`, as `@strapi/strapi` loads config files. [`loader/yaml.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/loader/yaml.ts) maps Deployer's YAML format to the same API. The loader registers the Strapi recipe before it reads the deploy file, so the deploy file can override every default. `importFile` loads another deploy file, so a team can split its tasks across files. It refuses `recipe/...` names. JavaScript reserves the name `import`, so the API function is `importFile`.

## Recipes

Deployer has a recipe per framework. This package has one target, so the Strapi recipe loads automatically and users never import it. The code keeps three files, so the port stays easy to compare with Deployer:

- [`recipes/common.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/recipes/common.ts) is a port of Deployer's `recipe/common.php` and `recipe/deploy/*`. The layout on a host is `.dep/` (lock, release log, git mirror), `releases/<n>`, `shared/` and the `current` symlink. `deploy:lock` creates the lock file with `set -C` (noclobber), so two deploys cannot both take it. When a deploy fails, the fail hooks remove the lock only if this deploy took it, and mark the new release with `BAD_RELEASE` if it is not live. `deploy:symlink` adds each release that goes live to `.dep/published_releases`. A rollback only picks a release from that list, so a release that failed, even one interrupted before the fail hooks ran, is never a target. A host without the list (deployed by an earlier version) treats every release as published, and only `BAD_RELEASE` excludes a release. `deploy:lock` fails with an error, not a lock message, when it cannot create the lock file. `deploy:cleanup` never deletes the live release, and refuses a `keep_releases` that is not a whole number.
- [`recipes/strapi.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/recipes/strapi.ts) registers the common flow, then adds `deps:install`, `strapi:build`, `strapi:check_env` and `strapi:restart`. It shares `.env`, `public/uploads` and `.tmp`. `.tmp` holds the default SQLite database, so it must survive each release. `restart_command` is required: the recipe does not pick a process manager. With `build_strategy: local`, `strapi:build_local` builds once on this machine and `strapi:update_code` uploads the release with rsync. Each host still installs its own `node_modules`, because native modules such as `sharp` are built for the system of the host.

- [`recipes/provision.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/recipes/provision.ts) is a port of Deployer's `recipe/provision`. The Strapi recipe registers it, so `strapi dep provision` is always available. Every `provision:*` task first sets `remote_user` and `become` to `provision_user` (`root`), so a host-level `become` does not wrap provision commands in sudo. Deployer's PHP steps become Node.js steps: Node.js from NodeSource with Corepack, Caddy as a reverse proxy, a systemd service that runs `npm run start` in `current_path`, a sudoers rule that lets `deployer` start, stop, restart and check that service without a password, and `shared/.env` with new secrets. [`recipes/provision/templates.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/recipes/provision/templates.ts) validates the options and renders each file and SQL script, without running commands. The unit tests cover it. Files go to the host through a quoted heredoc, so the shell expands nothing in them. Passwords use the `secret` run option, so they never show in the output. `assertPassword` refuses a missing value and `#` or spaces at either end, because `.env` holds values without quotes. PostgreSQL names are double-quoted, so their case matches `.env`. `provision:user` repairs the home mode, keys and groups of a `deployer` user that already exists. `strapi dep config` never resolves options whose names end in `password`, `passphrase`, `secret` or `token`.

Deployer's contrib recipes (Slack, Cloudflare, Sentry and others) are not ported. The package README shows each one as a short task in the deploy file.

## Differences from Deployer

- The Strapi recipe loads automatically. There is no `import: recipe/...`.
- Commands are `strapi dep <name>`. `dep list` and `dep init` keep their names inside the group.
- Verbosity is `-V`, `-VV`, `-VVV`, because `strapi -v` prints the version.
- The API is async: deploy files `await` `run()`, `get()`, `test()` and the other functions.
- Deployer checks the lock and writes it in two commands, and its fail hook always removes the lock. This port takes the lock in one command, removes it on failure only when it holds it, and rolls back only to releases that went live.
- The provision targets Node.js instead of PHP. It also fixes some Deployer behaviour: the firewall allows the port that `sshd -T` reports instead of port 22, SSH hardening goes in `sshd_config.d` and is checked with `sshd -t`, the database user gets rights on its own database only, and each database step connects as the provision user, so it also works alone.
- `become(user)` and the `become` option run commands through `sudo -H -u <user>`, as in Deployer.
- `commandSupportsOption` reads `--help` before `man`. Minimal Ubuntu images ship a `man` stub that exits with code 0 and hides the option.

## Tests

- Unit tests (`*.vitest.test.ts`) cover the config, selectors, the task order, SSH arguments, the YAML format and the provision templates. [`deploy-localhost.vitest.test.ts`](https://github.com/strapi/strapi/blob/develop/packages/cli/deployer/src/__tests__/deploy-localhost.vitest.test.ts) runs the common recipe against localhost with a local git repository.
- [`tests/cli/tests/deployer`](https://github.com/strapi/strapi/tree/develop/tests/cli/tests/deployer) runs `strapi dep` in a generated app.

## Related

- [`@strapi/strapi`](../../core/strapi/index.md): loads the `dep` commands.
- [`@strapi/cloud-cli`](../cloud/index.md): owns `strapi deploy`, an alias of `cloud:deploy`.
