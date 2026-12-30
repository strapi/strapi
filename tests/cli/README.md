# @strapi/tests-cli

The CLI test suite: Vitest, `*.cli-test.ts` files in `tests/cli/tests/`. A test runs a CLI
(`strapi`, `create-strapi-app`) in a child process, without a terminal. How to run it, databases,
ports and resets: [tests/README.md](../README.md).

```bash
yarn build                                   # once, and after changing packages/
yarn workspace @strapi/tests-cli test        # SQLite
TESTS_DATABASE=postgres yarn workspace @strapi/tests-cli test
yarn workspace @strapi/tests-cli test tests/strapi/version.cli-test.ts   # one folder or file
```

## A test file

Each file generates its app on an empty database. Nothing boots unless the test runs a command
that loads Strapi, or starts a server.

```ts
import type { App, Database } from '@strapi/tests-shared';
import { beforeAll, expect, it } from 'vitest';

import { createApp, runStrapi } from '../helpers';

let app: App;
let database: Database;

beforeAll(async () => {
  ({ app, database } = await createApp()); // app cli-<worker>
});

it('prints the version', async () => {
  const result = await runStrapi(app, ['version'], { database });
  expect(result.code, result.output).toBe(0);
});
```

## Helpers (`tests/helpers.ts`)

| Helper                                                          | What                                                                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `await createApp(scaffold, { name })`                           | Generate an app (`cli-<worker>` by default) on an empty database. `scaffold(app)` runs the scaffolders before anything boots.                |
| `await runStrapi(app, args, { database, env, input, timeout })` | Run the `strapi` CLI in the app, with the env its server gets (test plugin off). Returns `{ code, stdout, stderr, output }`, without colors. |
| `await run(bin, args, { cwd, env, input, timeout })`            | Run another Node CLI (`create-strapi-app`). stdin closes after `input`, so a prompt nobody answers fails instead of waiting.                 |
| `parseTable(output)`                                            | The rows of a table the CLI prints, keyed by its header.                                                                                     |

Data a command reads comes from `seedApp` of `@strapi/tests-shared`, before the command runs
(`tests/data-transfer/fixture.ts`). A command that talks to a running Strapi gets one from
`startServer` (`tests/data-transfer/transfer.cli-test.ts`).

## Debugging a failing test

- **What the CLI printed**: pass `result.output` as the assertion message, as above. A command
  that may hang gets a `timeout`: it is killed then, and returns what it printed with
  `code: null`.
- **The app** stays in `test-apps/next/<name>` after the run, until another file of that worker
  generates it again. Most files use `cli-<worker>`; `edition` uses `cli-edition-<worker>`, and
  `transfer` adds `cli-<worker>-remote`. The `create-strapi-app` files delete their projects
  after the run. Run the failing file alone to keep its app, then read its files there, and on
  SQLite its database (`.tmp/data.db`).
- **A debugger**: run `yarn workspace @strapi/tests-cli test <file> --inspect-brk --no-file-parallelism`
  and attach to port 9229. It stops in the test only: the CLI runs in another process.
