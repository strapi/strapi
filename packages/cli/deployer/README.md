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

On a new Ubuntu server, `strapi dep provision` installs all of this for you. See [Provision a server](#provision-a-server).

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

## Provision a server

`strapi dep provision` turns a new Ubuntu server (22.04 or newer) into one that runs Strapi. It connects as `root` with your SSH key, then:

1. Updates and upgrades the packages, and installs git, rsync, build tools, Caddy and fail2ban.
2. Turns off SSH password logins, if `root` has a key in `~/.ssh/authorized_keys`.
3. Turns on the firewall, and allows SSH, HTTP and HTTPS.
4. Creates the `deployer` user, with a sudo password and your SSH keys, and prints its public key. Add this key as a read-only deploy key of your git repository.
5. Installs Node.js from NodeSource, and turns on Corepack for Yarn and pnpm.
6. Installs PostgreSQL, MySQL or MariaDB, and creates a database and a user that can use only this database.
7. Configures Caddy as an HTTPS reverse proxy for your domain. Caddy gets the certificate.
8. Creates a systemd service that runs `npm run start` in the current release, and lets `deployer` restart it without a password.
9. Creates `<deploy_path>/shared/.env` with new secrets and the database settings. If the file exists, it stays as it is.

Configure the host for the provision and the deploys:

```ts
import { host } from '@strapi/deployer';

host('production')
  .setHostname('203.0.113.10')
  .setRemoteUser('deployer')
  .set('deploy_path', '~/strapi')
  .set('domain', 'cms.example.com')
  .set('db_type', 'postgresql')
  .set('sudo_password', process.env.SUDO_PASSWORD)
  .set('restart_command', 'sudo systemctl restart strapi');
```

Then provision the server and deploy:

```bash
SUDO_PASSWORD=… npx strapi dep provision
npx strapi dep deploy
```

The provision asks for each option that you did not set. At the end of the questions, it prints the answers as code for your deploy file. You can run the provision again: each step checks what exists first. `~` in `deploy_path` is the home of `deployer`.

| Option           | Default                    | What it does                                                                 |
| ---------------- | -------------------------- | ---------------------------------------------------------------------------- |
| `domain`         | asked                      | Domain that Caddy serves. Point its DNS to the server before the provision.  |
| `db_type`        | asked                      | `postgresql`, `mysql`, `mariadb` or `none`. With `none`, Strapi uses SQLite. |
| `db_name`        | asked, `strapi`            | Database name.                                                               |
| `db_user`        | asked, `strapi`            | Database user.                                                               |
| `db_password`    | from `shared/.env`, or new | Database password. If you give none, the provision generates one. No `#`.    |
| `sudo_password`  | asked                      | Password of `deployer` for sudo. Required to create the user. Must be set.   |
| `node_version`   | `22`                       | Major version of Node.js.                                                    |
| `app_port`       | `1337`                     | Port that Strapi listens on, on `127.0.0.1` only.                            |
| `service_name`   | `strapi`                   | Name of the systemd service.                                                 |
| `provision_user` | `root`                     | User that the provision connects as.                                         |

Each step is a task that you can run alone, for example `strapi dep provision:website`. `provision:ssh_copy_id` adds your public key to `deployer`. `logs:access`, `logs:caddy` and `logs:service` show the logs.

Strapi runs behind Caddy, so tell it to trust the proxy. In `config/server.ts`, set `url: env('PUBLIC_URL')` and `proxy: true`. The provision puts `PUBLIC_URL` in `shared/.env`.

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
| `strapi dep provision`       | Sets up a new Ubuntu server to run Strapi.                 |
| `strapi dep <task>`          | Runs any task, for example `strapi dep notify`.            |
| `strapi dep run "<command>"` | Runs a shell command on the hosts, in the current release. |
| `strapi dep ssh [host]`      | Opens a shell on a host, in the current release.           |
| `strapi dep tree <task>`     | Shows the tasks that a task runs, with its hooks.          |
| `strapi dep config`          | Shows the configuration of the hosts. Hides passwords.     |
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

Run a database backup before each release goes live. This example uses PostgreSQL. It reads the database settings that Strapi uses from the shared `.env`, and keeps the dump in the shared directory.

```ts
import { before, run, task } from '@strapi/deployer';

task('db:backup', async () => {
  await run('mkdir -p {{deploy_path}}/shared/backups');
  await run(
    'set -a && . {{deploy_path}}/shared/.env && set +a && ' +
      'PGPASSWORD="$DATABASE_PASSWORD" pg_dump -h "$DATABASE_HOST" -p "$DATABASE_PORT" ' +
      '-U "$DATABASE_USERNAME" "$DATABASE_NAME" | gzip > {{deploy_path}}/shared/backups/$(date +%Y%m%d%H%M%S).sql.gz'
  );
});

before('deploy:symlink', 'db:backup');
```

## Licence

See [LICENSE](./LICENSE).
