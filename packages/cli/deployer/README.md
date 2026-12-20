# @strapi/deployer

Deploy a Strapi project to your own servers over SSH, with no downtime. The configuration model and the commands come from [Deployer](https://deployer.org): hosts, tasks, hooks, a directory per release, a `current` symlink, rollback and a deploy lock.

## Install

Install the package in your Strapi project. Use the same major version as `@strapi/strapi`.

```bash
npm install --save-dev @strapi/deployer
```

The `strapi` CLI then shows the `strapi dep` commands.

## What a server needs

- SSH access with a key.
- `bash`, `git` and `rsync`.
- Node.js and the package manager of the project (npm, Yarn or pnpm) on the `PATH` of a login shell.
- A process manager that restarts Strapi, for example PM2 or systemd.

## Get started

1. Create a deploy file. The command asks for the repository, the server and the restart command.

   ```bash
   npx strapi dep init
   ```

2. On the server, put the production configuration in `<deploy_path>/shared/.env`. If this file is empty, the first deploy stops.
3. Deploy.

   ```bash
   npx strapi dep deploy
   ```

## Deploy file

The deploy file is `deploy.ts`, `deploy.js` or `deploy.yaml` at the root of the project.

```ts
// deploy.ts
import { after, host, run, set, task } from '@strapi/deployer';

set('repository', 'git@github.com:acme/cms.git');
set('keep_releases', 5);
set('restart_command', 'pm2 reload cms');

host('cms.example.com')
  .setRemoteUser('deploy')
  .setDeployPath('~/cms')
  .setLabels({ stage: 'production' });

host('staging.example.com')
  .setRemoteUser('deploy')
  .setDeployPath('~/cms')
  .setLabels({ stage: 'staging' });

task('notify', async () => {
  await run('curl -fsS -X POST https://example.com/deployed');
});

after('deploy:success', 'notify');
```

The same configuration in YAML:

```yaml
# deploy.yaml
config:
  repository: git@github.com:acme/cms.git
  keep_releases: 5
  restart_command: pm2 reload cms

hosts:
  cms.example.com:
    remote_user: deploy
    deploy_path: ~/cms
    labels:
      stage: production

tasks:
  notify:
    - run: curl -fsS -X POST https://example.com/deployed

after:
  deploy:success: notify
```

The API functions that talk to a host are async. In a task, use `await` with `run()`, `get()`, `test()`, `cd()`, `upload()` and `download()`. The Strapi recipe loads before the deploy file. It defines the `deploy` task and the defaults below, and the deploy file can override any of them.

To split tasks across files, load another file with `importFile('deploy/tasks.ts')`, or with `import:` in YAML. JavaScript reserves the name `import`, so the function is `importFile()`.

## Commands

Tasks, `run` and `config` accept a host selector, for example `stage=production`, `role=web&stage=production` or a host alias. With no selector, they use the `default_selector` option, or the only host. `ssh` takes one host alias. `tree`, `hosts`, `list` and `init` take no selector.

| Command                      | What it does                                               |
| ---------------------------- | ---------------------------------------------------------- |
| `strapi dep deploy`          | Deploys a new release.                                     |
| `strapi dep rollback`        | Points `current` to the previous release.                  |
| `strapi dep releases`        | Shows the releases.                                        |
| `strapi dep deploy:unlock`   | Removes the deploy lock after an interrupted deploy.       |
| `strapi dep <task>`          | Runs any task, for example `strapi dep notify`.            |
| `strapi dep run "<command>"` | Runs a shell command on the hosts, in the current release. |
| `strapi dep ssh [host]`      | Opens a shell on a host, in the current release.           |
| `strapi dep tree <task>`     | Shows the tasks that a task runs, with its hooks.          |
| `strapi dep config`          | Shows the configuration of the hosts.                      |
| `strapi dep hosts`           | Lists the hosts.                                           |
| `strapi dep list`            | Lists the tasks.                                           |
| `strapi dep init`            | Creates a deploy file.                                     |

Options:

| Option                            | Commands                      | What it does                                            |
| --------------------------------- | ----------------------------- | ------------------------------------------------------- |
| `-f <file>`                       | all                           | Uses another deploy file. With `init`, writes it.       |
| `-V`, `-VV`, `-VVV`               | all                           | Shows commands, then their output, then debug details.  |
| `-n`                              | all                           | Asks no questions and uses the default answers.         |
| `--no-ansi`                       | all                           | Turns off colours.                                      |
| `-o key=value`                    | tasks, `run`, `ssh`, `config` | Sets a configuration option for this run.               |
| `--hosts a,b`, `--roles a,b`      | tasks, `run`, `ssh`, `config` | Runs on these host aliases, or hosts with these roles.  |
| `--limit <n>`                     | tasks, `run`, `ssh`, `config` | Runs a task on at most `n` hosts at the same time.      |
| `--plan`                          | tasks                         | Shows which tasks run on which hosts, and runs nothing. |
| `--branch`, `--tag`, `--revision` | tasks                         | Deploys this git reference.                             |

`strapi deploy`, without `dep`, is the Strapi Cloud command.

## Layout on the server

```
<deploy_path>/
  .dep/          deploy lock, release log and git mirror
  releases/1     one directory per release
  shared/        .env, public/uploads and .tmp, kept across releases
  current ->     symlink to the live release
```

`.tmp` holds the default SQLite database. The Strapi recipe shares it. The data then stays in place for each new release.

## Strapi recipe options

| Option            | Default                       | What it does                                                                                          |
| ----------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `restart_command` | empty                         | Command that restarts Strapi. If it is empty, a deploy fails.                                         |
| `build_strategy`  | `server`                      | `server` builds on each host. `local` builds once on this machine and uploads the release with rsync. |
| `node_env`        | `production`                  | `NODE_ENV` for the build.                                                                             |
| `package_manager` | from the lockfile             | `npm`, `yarn` or `pnpm`.                                                                              |
| `install_command` | from the package manager      | Installs the dependencies, devDependencies included.                                                  |
| `build_command`   | `<package manager> run build` | Builds the admin panel.                                                                               |
| `shared_files`    | `['.env']`                    | Files kept across releases.                                                                           |
| `shared_dirs`     | `['public/uploads', '.tmp']`  | Directories kept across releases.                                                                     |
| `keep_releases`   | `10`                          | Releases to keep. `-1` keeps all of them.                                                             |
| `check_env`       | `true`                        | If `shared/.env` is empty, stops the deploy.                                                          |

With `build_strategy: local`, each host still installs its own `node_modules`. Native modules, such as `sharp`, must be built for the system of the server.

## Examples

These tasks replace the contrib recipes of Deployer. Each one is a few lines in the deploy file.

Post to Slack after a deploy. `SLACK_WEBHOOK_URL` is an incoming webhook URL, in the environment of the machine that deploys.

```ts
import { after, get, runLocally, task } from '@strapi/deployer';

task('slack:notify', async () => {
  const text = `Deployed ${await get('target')} to ${await get('alias')}`;
  await runLocally(
    `curl -fsS -X POST -H 'Content-Type: application/json' --data '${JSON.stringify({ text })}' "$SLACK_WEBHOOK_URL"`
  );
}).once();

after('deploy:success', 'slack:notify');
```

Purge the Cloudflare cache after a deploy. `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN` are in the environment of the machine that deploys.

```ts
import { after, runLocally, task } from '@strapi/deployer';

task('cloudflare:purge', async () => {
  await runLocally(
    'curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/$CLOUDFLARE_ZONE_ID/purge_cache" ' +
      '-H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" ' +
      `--data '{"purge_everything":true}'`
  );
}).once();

after('deploy:success', 'cloudflare:purge');
```

Create a Sentry release with the deployed commit. The machine that deploys needs `sentry-cli` and its usual environment variables.

```ts
import { after, cd, run, runLocally, task } from '@strapi/deployer';

task('sentry:release', async () => {
  await cd('{{current_path}}');
  const revision = await run('cat REVISION');
  await runLocally(`sentry-cli releases new ${revision}`);
  await runLocally(`sentry-cli releases set-commits ${revision} --auto`);
  await runLocally(`sentry-cli releases finalize ${revision}`);
  await runLocally(`sentry-cli releases deploys ${revision} new -e production`);
}).once();

after('deploy:success', 'sentry:release');
```

Run a database backup before each release goes live. This example uses PostgreSQL. It reads the database settings that Strapi uses from the shared `.env`, keeps the dump in the shared directory, and keeps the 10 newest dumps. If the dump fails, the deploy stops before the new release goes live.

```ts
import { before, run, task } from '@strapi/deployer';

task('db:backup', async () => {
  const dir = '{{deploy_path}}/shared/backups';
  const name = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const file = `${dir}/${name}.sql.gz`;

  await run(`mkdir -p ${dir}`);
  await run(
    'set -a && . {{deploy_path}}/shared/.env && set +a && set -o pipefail && ' +
      'PGPASSWORD="$DATABASE_PASSWORD" pg_dump -h "$DATABASE_HOST" -p "$DATABASE_PORT" ' +
      `-U "$DATABASE_USERNAME" "$DATABASE_NAME" | gzip > ${file}.tmp && mv ${file}.tmp ${file} ` +
      `|| { rm -f ${file}.tmp; exit 1; }`
  );
  await run(`ls -1t ${dir}/*.sql.gz | tail -n +11 | xargs rm -f --`);
});

before('deploy:symlink', 'db:backup');
```

For MySQL or MariaDB, replace the `pg_dump` command with `MYSQL_PWD="$DATABASE_PASSWORD" mysqldump -h "$DATABASE_HOST" -P "$DATABASE_PORT" -u "$DATABASE_USERNAME" "$DATABASE_NAME"`.

Check that Strapi answers after the restart, and roll back if it does not. Strapi answers `/_health` with status 204 when it runs. The task reads the port from the shared `.env`, and tries for one minute.

```ts
import { after, invoke, run, task, warning } from '@strapi/deployer';

task('strapi:health', async () => {
  try {
    await run(
      'set -a && . {{deploy_path}}/shared/.env && set +a && ' +
        'curl -fsS -o /dev/null --retry 30 --retry-delay 2 --retry-connrefused ' +
        '"http://127.0.0.1:${PORT:-1337}/_health"'
    );
  } catch (error) {
    await warning('Strapi does not answer: rolling back to the previous release');
    await invoke('rollback');
    throw error;
  }
});

after('deploy:symlink', 'strapi:health');
```

The Strapi recipe restarts Strapi after `deploy:symlink`, so this check runs after the restart. The rollback also restarts Strapi. The deploy still fails, so you see the error.

## Licence

See [LICENSE](./LICENSE).
