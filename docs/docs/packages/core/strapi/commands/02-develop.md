---
title: Develop
description: 'Documentation of the Strapi develop command.'
tags:
  - cli
review_notes:
  - 'Lists `--watch-admin` without its default. The command sets it to `true`, and `--no-watch-admin` turns it off (`src/cli/commands/develop.ts`).'
status: needs-review
---

The `develop` command is used to develop your strapi node application e.g. creating content-types in the `content-type-builder` as well as "watching" the admin panel with webpack for local development whether in the strapi monorepo or in a standalone project.

## Usage

```bash
strapi develop
```

### Options

```bash
Start your Strapi application in development mode

Options:
  --polling         Watch for file changes in network directories (default: false)
  --watch-admin     Watch the admin panel for hot changes
  --open            Open the admin in your browser when develop starts (development only), even if an admin user exists
  --no-open         Do not open the admin in your browser, even on the first run
  -h, --help        Display help for command
```

## How it works

The admin opens in a browser from `Strapi.openAdmin()` after the server listens, and only in the `development` environment: with `NODE_ENV=production`, neither flag opens it. Without a flag, it opens only when no admin user exists and `admin.autoOpen` is not `false`.

`--open` opens the admin when the first worker starts, even if an admin user exists or `admin.autoOpen` is `false`. `--no-open` never opens it, including on the first run and on restarts.

On a restart after a file change (for example a Content-Type Builder save), the primary forks the new worker with `STRAPI_DEVELOP_RESTART=true`, but only after a worker's server has listened. A worker that failed before that (for example a TypeScript error) does not count, so the worker that replaces it keeps `--open`. A restarted worker ignores `--open` and uses the default behaviour. Once an admin user exists, `--open` does not open a new tab on each reload. While no admin user exists, the default behaviour still opens a tab on every restart, with or without `--open`. `--no-open` still applies.

The flag is passed to `createStrapi()` as the `open` option. It is kept on the Strapi instance, not in the app config, so a user `config/open.*` file still loads. Neither flag changes `config/admin`.

The admin dev server runs Vite in middleware mode, so it never opens a browser.

The develop command sets itself up much like the [build](./01-build.md) command. Once we've injected our middlewares, we load the strapi instance and then generate the types based off the user's instance as well as potentially compiling any TS server code if we're in a TS project. The final step is to watch the project directory so we can restart the strapi instance in real-time as a user is developing their project & being the actual strapi instance.

The worker watches the project with chokidar. A file that is created, changed or deleted calls `strapi.reload()`, unless `strapi.reload.isWatching` is `false` or a reload is already running. The Content-Type Builder turns watching off while it saves. When it refuses a save, it rolls its files back and calls `strapi.reload.resumeWatching()`. Chokidar can report the writes of the save and of the rollback after that call. So on each `resumeWatching()`, the watcher records every file it watches, and from then on restarts only for a file that differs from that record. It reads the files in the next few milliseconds, not during the call. For a file of 1 MiB or less, the record is a SHA-256 hash of its content. For a bigger file, such as a `strapi export` archive in the project folder, it is the size and modification time, so the file is not read. Chokidar drops a deleted file from its list at once, but with fs.watch (Linux, Windows) it reports the deletion up to 100 ms later, or reports a change when the file comes back within that time. So the record also covers the files chokidar listed when its first scan finished and at each earlier `resumeWatching()`, and the files of the events it reported while watching was off. A file that did not exist then and does not exist now is unchanged. Until the first `resumeWatching()`, every event restarts the server. After it, an event on a file whose content did not change, such as a `touch`, does not restart it, except for a file bigger than 1 MiB.

In a TypeScript project, the primary process does every compile of the session. It compiles once without diagnostics before it forks a worker, so the worker can load the compiled app, and again on each reload. After the type generators ran, the worker sends `{ type: 'compile-ts' }` to the primary, which compiles with diagnostics and answers `{ type: 'compile-ts-result', error }`. The primary forks its workers with `STRAPI_DEVELOP_COMPILE_IN_PRIMARY=true` for that, a worker without it compiles itself. The primary lives as long as `strapi develop`, so it keeps one compiler (`createCompiler()` from `@strapi/typescript-utils`) for the session: each compile reuses the files the previous one parsed, mostly the declaration files of the dependencies, and parses only the files whose modification time or size changed.

Develop runs the type generators silently. If a generator fails or its file cannot be saved, develop fails the "Generating types" spinner, logs the error at error level, and goes on to the next step. In a TypeScript project, that step is the TS compile, which reports type errors and can still stop the instance when the type files are stale. The generators all run before any file is saved, so a generator failure leaves every type file as it was. The files are saved one after another, so when a save fails, the files saved before it are already updated. A Prettier error while formatting a generated file is not a failure: the generator writes the file unformatted. The generators run silently, so develop then logs one warning line that names the unformatted files and points to `strapi ts:generate-types` for the error.

If a step fails after the strapi instance is loaded (for example the TS compile reports type errors), develop logs the errors, destroys the loaded instance so its cron jobs and other bootstrap work stop, closes the admin bundler when `--watch-admin` is on, and keeps watching. There are two exceptions: a `destroy()` that throws makes the worker exit (see below), and a failure in `start()` never reaches this path because develop does not await `start()`. `start()`, or for a port already in use the HTTP server's `error` listener, calls `stopWithError()`: it logs the error, sends `stop` to the primary and exits with code 1, so a port already in use stops `strapi develop`. The next file change restarts the instance, and the new worker starts a new admin bundler. `destroy()` removes every process listener, so develop adds back an exit on `disconnect`: the worker exits when the primary exits or is killed. A file change also exits the worker when the IPC channel to the primary is closed.

If `destroy()` throws during that stop, the instance is only partly destroyed: cron, the server or the database connection can still run. Develop then logs the error, sends `stop` to the primary and exits the worker, so `strapi develop` exits instead of forking a second worker next to it. On a restart, the worker's `kill` handler does not catch a `destroy()` that throws: the error becomes an unhandled rejection, and the worker sends neither `killed` nor `stop`, so the primary does not fork a new worker either. Develop does not exit the worker itself. What happens next depends on how the process handles unhandled rejections.

## Node Usage

```ts
import { develop, DevelopOptions } from '@strapi/admin/_internal';

const args: DevelopOptions = {
  // ...
};

await develop(args);
```

### Options

```ts
interface DevelopOptions extends CLIContext {
  /**
   * The directory to build the command was ran from
   */
  cwd: string;
  /**
   * The logger to use.
   */
  logger: Logger;
  /**
   * Open the admin in a browser after the server listens. `true` opens it on the first start of
   * the session, `false` never opens it, `undefined` keeps the default (only when no admin user
   * exists and `admin.autoOpen` is not `false`).
   */
  open?: boolean;
  /**
   * Watch for file changes in network directories
   */
  polling?: boolean;
  /**
   * The tsconfig to use for the build. If undefined, this is not a TS project.
   */
  tsconfig?: TsConfig;
  /**
   * Watch the admin for changes
   */
  watchAdmin?: boolean;
}

interface Logger {
  warnings: number;
  errors: number;
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  log: (...args: unknown[]) => void;
  spinner: (text: string) => Pick<ora.Ora, 'succeed' | 'fail' | 'start' | 'text'>;
}

interface TsConfig {
  config: ts.ParsedCommandLine;
  path: string;
}
```
