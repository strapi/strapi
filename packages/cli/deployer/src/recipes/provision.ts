import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ask,
  askChoice,
  askConfirmation,
  askHiddenResponse,
  become,
  currentHost,
  desc,
  get,
  info,
  invoke,
  run,
  set,
  task,
  test,
  warning,
  writeln,
  type RunOptions,
} from '../api';
import { getDeployer } from '../deployer';
import { escapeShellArg } from '../utils/shell';
import {
  DB_TYPES,
  DEPLOYER_USER,
  UNAVAILABLE_PAGE,
  assertDomain,
  assertIdentifier,
  assertNodeVersion,
  assertPassword,
  assertPath,
  assertPort,
  assertServiceName,
  generatePassword,
  generateSecrets,
  heredocCommand,
  mysqlSetupSql,
  parseOsRelease,
  postgresSetupSql,
  readEnvValue,
  renderCaddyfile,
  renderEnvFile,
  renderSudoers,
  renderSystemdUnit,
  resolveDeployPath,
  sudoersFile,
  unsupportedSystemReason,
  writeFileCommand,
  type DatabaseSettings,
  type DbType,
} from './provision/templates';

const APT_ENV = { DEBIAN_FRONTEND: 'noninteractive' };

/** Waits for the apt lock instead of failing while unattended-upgrades runs on a new server. */
const APT_GET = 'apt-get -o DPkg::Lock::Timeout=300';

/**
 * Checks the Caddy configuration as the caddy user. As root, the check would create the access
 * log owned by root, and Caddy could then not write to it.
 */
const CADDY_VALIDATE =
  'runuser -u caddy -- caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile';

const PACKAGES = [
  'acl',
  'apt-transport-https',
  'build-essential',
  'caddy',
  'ca-certificates',
  'curl',
  'debian-archive-keyring',
  'debian-keyring',
  'fail2ban',
  'git',
  'gnupg',
  'make',
  'ncdu',
  'openssl',
  'pkg-config',
  'python-is-python3',
  'rsync',
  'sqlite3',
  'sudo',
  'ufw',
  'unzip',
  'uuid-runtime',
];

/**
 * Every provision task connects as `provision_user` (root), as in Deployer. It also runs as that
 * user: a `become` option of the host (for example `deployer`) would otherwise wrap every command
 * in `sudo -u deployer`. getShell adds no sudo when `become` equals the remote user.
 */
const asProvisionUser = async () => {
  const user = await get<string>('provision_user');
  set('remote_user', user);
  set('become', user);
};

const apt = (args: string, options: RunOptions = {}) =>
  run(`${APT_GET} ${args}`, { env: APT_ENV, timeout: 900, ...options });

const deployPath = async () =>
  resolveDeployPath(assertPath(await get<string>('deploy_path'), 'deploy_path'));

const sharedEnvFile = async () => `${await deployPath()}/shared/.env`;

/** Reads a value from the site's shared .env file, without printing it. */
const readSharedEnv = async (key: string): Promise<string | undefined> => {
  const file = escapeShellArg(await sharedEnvFile());
  const text = await run(`if [ -f ${file} ]; then cat ${file}; fi`, {
    hideOutput: true,
    nothrow: true,
  });
  return readEnvValue(text, key);
};

const databaseSettings = async (): Promise<DatabaseSettings | undefined> => {
  const type = await get<DbType>('db_type');
  if (type === 'none') {
    return undefined;
  }
  return {
    type,
    name: assertIdentifier(await get<string>('db_name'), 'db_name'),
    user: assertIdentifier(await get<string>('db_user'), 'db_user'),
    password: assertPassword(await get<string>('db_password'), 'db_password'),
  };
};

const userExists = () => test(`id ${DEPLOYER_USER} >/dev/null 2>&1`);

/**
 * Provision recipe, ported from Deployer's `recipe/provision`. It turns a new Ubuntu server into
 * one that can run Strapi: packages, SSH and firewall hardening, a deployer user, Node.js, a
 * database, Caddy as an HTTPS reverse proxy, and a systemd service for Strapi.
 */
export const registerProvisionRecipe = () => {
  // -------------------------------------------------------------------------
  // Config
  // -------------------------------------------------------------------------

  set('provision_user', 'root');
  set('node_version', '22');
  set('app_port', 1337);
  set('service_name', 'strapi');

  set('lsb_release', () => run('lsb_release -s -c'));

  set('sudo_password', () => {
    if (!getDeployer().interactive) {
      throw new Error(
        'Set the "sudo_password" option, for example from an environment variable: ' +
          ".set('sudo_password', process.env.SUDO_PASSWORD)."
      );
    }
    return askHiddenResponse(`Password for sudo (user ${DEPLOYER_USER}):`);
  });

  set('domain', async () => ask('Domain:', await get<string>('hostname')));

  set(
    'db_type',
    async () => (await askChoice('Which database to install?', [...DB_TYPES], 'none')) as DbType
  );
  set('db_name', () => ask('Database name:', 'strapi'));
  set('db_user', () => ask('Database user:', 'strapi'));

  // A new provision keeps the password that the site's .env file already uses.
  set('db_password', async () => {
    const existing = await readSharedEnv('DATABASE_PASSWORD');
    if (existing) {
      return existing;
    }
    if (getDeployer().interactive) {
      const answer = await askHiddenResponse('Database password (leave empty to generate one):');
      if (answer) {
        return answer;
      }
    }
    return generatePassword();
  });

  // -------------------------------------------------------------------------
  // Tasks
  // -------------------------------------------------------------------------

  desc('Provisions the server');
  task('provision', [
    'provision:check',
    'provision:configure',
    'provision:update',
    'provision:upgrade',
    'provision:install',
    'provision:ssh',
    'provision:firewall',
    'provision:user',
    'provision:node',
    'provision:databases',
    'provision:server',
    'provision:website',
    'provision:service',
    'provision:env',
    'provision:verify',
  ]);

  desc('Checks that the server runs a supported Ubuntu');
  task('provision:check', async () => {
    await asProvisionUser();

    const reason = unsupportedSystemReason(parseOsRelease(await run('cat /etc/os-release')));
    if (reason) {
      await warning(reason);
      if (!(await askConfirmation('Do you want to continue? (Not recommended)', false))) {
        throw new Error('Provision stopped because the system is not supported.');
      }
    }
  }).oncePerNode();

  desc('Collects the provision settings');
  task('provision:configure', async () => {
    await asProvisionUser();

    if (!currentHost().config.has('deploy_path')) {
      throw new Error('Set the "deploy_path" option of the host, for example "~/strapi".');
    }
    await deployPath();

    const shown = ['domain', 'db_type'];
    const secrets: string[] = [];

    if (!(await userExists())) {
      secrets.push('sudo_password');
    }

    const values: Record<string, string> = {};
    values.domain = assertDomain(await get<string>('domain'));
    values.db_type = await get<DbType>('db_type');
    if (!DB_TYPES.includes(values.db_type as DbType)) {
      throw new Error(`The "db_type" option must be one of: ${DB_TYPES.join(', ')}.`);
    }
    assertNodeVersion(await get<string>('node_version'));
    assertPort(await get<number>('app_port'));
    assertServiceName(await get<string>('service_name'));

    if (values.db_type !== 'none') {
      shown.push('db_name', 'db_user');
      secrets.push('db_password');
      await databaseSettings().then((database) => {
        values.db_name = database?.name ?? '';
        values.db_user = database?.user ?? '';
      });
    }

    // Checks the passwords now, before any change to the server.
    for (const name of secrets) {
      assertPassword(await get(name), name);
    }

    // Prints the answers as code, so the next provision needs no questions.
    const { config } = currentHost();
    if (shown.some((name) => !config.hasOwn(name))) {
      const lines = shown.map((name) => `  .set('${name}', '${values[name]}')`);
      await writeln(
        [
          '',
          '====== Configuration start ======',
          `host('${currentHost().alias}')`,
          ...lines,
          `  .set('restart_command', 'sudo systemctl restart ${await get<string>('service_name')}');`,
          `// Do not put ${secrets.join(' or ') || 'passwords'} in this file: read them from environment variables.`,
          '====== Configuration end ======',
          '',
        ].join('\n')
      );
    }
  });

  desc('Adds the package repositories and updates the package lists');
  task('provision:update', async () => {
    await asProvisionUser();
    const nodeVersion = assertNodeVersion(await get<string>('node_version'));

    await apt('update');
    await apt('install -y curl gnupg ca-certificates');

    // Caddy
    await run(
      "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg"
    );
    await run(
      "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list"
    );

    // Node.js from NodeSource, preferred over the older Ubuntu package.
    await run(
      'curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg'
    );
    await run(
      `echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${nodeVersion}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list`
    );
    await run(
      writeFileCommand(
        '/etc/apt/preferences.d/nodejs',
        'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600'
      )
    );

    await apt('update');
  })
    .oncePerNode()
    .verbose();

  desc('Upgrades all packages');
  task('provision:upgrade', async () => {
    await asProvisionUser();
    await apt('upgrade -y');
  })
    .oncePerNode()
    .verbose();

  desc('Installs the packages');
  task('provision:install', async () => {
    await asProvisionUser();
    await apt(`install -y ${PACKAGES.join(' ')}`);
  })
    .oncePerNode()
    .verbose();

  desc('Turns off SSH password logins');
  task('provision:ssh', async () => {
    await asProvisionUser();

    // Turning off passwords without a key would lock the provision user out.
    if (!(await test('[ -s ~/.ssh/authorized_keys ]'))) {
      await warning(
        'No key in ~/.ssh/authorized_keys of the provision user: SSH password logins stay on.'
      );
      return;
    }

    // Ubuntu reads sshd_config.d first, and the first value wins, so this overrides cloud-init.
    await run(
      writeFileCommand(
        '/etc/ssh/sshd_config.d/00-strapi-deployer.conf',
        '# Created by strapi dep provision.\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password'
      )
    );
    await run('ssh-keygen -A');
    await run('sshd -t');
    await run('systemctl restart ssh || service ssh restart');
  }).oncePerNode();

  desc('Sets up the firewall');
  task('provision:firewall', async () => {
    await asProvisionUser();
    // The port that sshd listens on. The port in the host config can differ behind port forwarding.
    const sshPorts = (
      await run("sshd -T 2>/dev/null | awk '/^port /{print $2}'", { nothrow: true })
    )
      .split('\n')
      .map((port) => port.trim())
      .filter((port) => /^\d+$/.test(port));

    for (const port of sshPorts.length > 0 ? sshPorts : ['22']) {
      await run(`ufw allow ${port}/tcp`);
    }
    await run('ufw allow 80/tcp');
    await run('ufw allow 443/tcp');
    await run('ufw --force enable');
  }).oncePerNode();

  desc(`Creates the ${DEPLOYER_USER} user`);
  task('provision:user', async () => {
    await asProvisionUser();
    const home = `/home/${DEPLOYER_USER}`;

    // Only creating the user, its sudo rights and its password depend on whether it exists. The rest
    // runs every time, so a user made outside this recipe (Ubuntu 22.04 and newer create homes
    // with mode 750) or by a run that stopped halfway is completed. Each step is idempotent.
    if (await userExists()) {
      await info(`user ${DEPLOYER_USER} already exists`);
    } else {
      const password = assertPassword(await get('sudo_password'), 'sudo_password');

      await run(`useradd --create-home --shell /bin/bash ${DEPLOYER_USER}`);
      await run(`usermod -a -G sudo ${DEPLOYER_USER}`);
      await run('chpasswd <<< %secret%', {
        secret: escapeShellArg(`${DEPLOYER_USER}:${password}`),
      });
      await run(`touch ${home}/.sudo_as_admin_successful`);
      await run(
        `sed -i 's/#force_color_prompt=yes/force_color_prompt=yes/' ${home}/.bashrc || true`
      );
      await run(`chown -R ${DEPLOYER_USER}:${DEPLOYER_USER} ${home}`);
    }

    await run(`mkdir -p ${home}/.ssh`);

    // The provision user's keys can also log in as the deployer user. Keys already there stay.
    await run(
      `if [ ! -s ${home}/.ssh/authorized_keys ]; then cp ~/.ssh/authorized_keys ${home}/.ssh/authorized_keys 2>/dev/null || true; fi`
    );
    await run(`touch ${home}/.ssh/authorized_keys`);

    await run(`chown -R ${DEPLOYER_USER}:${DEPLOYER_USER} ${home}/.ssh`);
    await run(`chown ${DEPLOYER_USER}:${DEPLOYER_USER} ${home}`);
    // Caddy reads the site's Caddyfile and logs under the home, so the home must be traversable.
    await run(`chmod 755 ${home}`);
    await run(`chmod 700 ${home}/.ssh`);
    await run(`chmod 600 ${home}/.ssh/authorized_keys`);

    await run(`usermod -a -G www-data ${DEPLOYER_USER}`);
    await run(`usermod -a -G caddy ${DEPLOYER_USER}`);
    // Lets the logs:caddy and logs:service tasks read the journal without sudo.
    await run(`usermod -a -G systemd-journal ${DEPLOYER_USER}`);

    // A key for the deployer user, to add as a read-only deploy key of the git repository.
    const key = `${home}/.ssh/id_ed25519`;
    if (!(await test(`[ -f ${key} ]`))) {
      await run(`runuser -u ${DEPLOYER_USER} -- ssh-keygen -q -f ${key} -t ed25519 -N ""`);
    }
    await info(
      `public key of ${DEPLOYER_USER}, to add as a deploy key of your repository:\n${await run(`cat ${key}.pub`)}`
    );
  }).oncePerNode();

  desc(`Copies your public key to the ${DEPLOYER_USER} user`);
  task('provision:ssh_copy_id', async () => {
    await asProvisionUser();

    const defaultKeys = ['id_ed25519.pub', 'id_ecdsa.pub', 'id_rsa.pub'].map((file) =>
      path.join(os.homedir(), '.ssh', file)
    );
    const keyFile = defaultKeys.find((file) => existsSync(file));
    const publicKey = (
      keyFile ? readFileSync(keyFile, 'utf8') : await ask('Public key:', '')
    ).trim();

    if (!publicKey) {
      await info('no public key found or given: nothing to copy');
      return;
    }

    const authorizedKeys = `/home/${DEPLOYER_USER}/.ssh/authorized_keys`;
    await run(
      `grep -qxF "$PUBLIC_KEY" ${authorizedKeys} 2>/dev/null || echo "$PUBLIC_KEY" >> ${authorizedKeys}`,
      { env: { PUBLIC_KEY: publicKey } }
    );
  });

  desc('Installs Node.js and turns on Corepack for yarn and pnpm');
  task('provision:node', async () => {
    await asProvisionUser();
    const nodeVersion = assertNodeVersion(await get<string>('node_version'));

    await apt('install -y nodejs');

    const installed = await run('node --version');
    if (!installed.startsWith(`v${nodeVersion}.`)) {
      throw new Error(
        `Node.js ${installed} is installed, but "node_version" is ${nodeVersion}. Run provision:update, then this task again.`
      );
    }

    // Node.js 25 and newer no longer ship Corepack.
    await run(
      'if ! command -v corepack >/dev/null; then npm install -g corepack; fi && corepack enable'
    );
    await run(
      writeFileCommand('/etc/profile.d/corepack.sh', 'export COREPACK_ENABLE_DOWNLOAD_PROMPT=0')
    );
  })
    .oncePerNode()
    .verbose();

  desc('Installs the database');
  task('provision:databases', async () => {
    await asProvisionUser();

    const type = await get<DbType>('db_type');
    if (type === 'none') {
      return;
    }
    await invoke(`provision:${type}`);
  }).limit(1);

  const provisionMysql = async (serverPackage: string, service: string) => {
    await asProvisionUser();
    const database = await databaseSettings();
    if (!database) {
      return;
    }
    await apt(`install -y ${serverPackage}`);
    await run(`systemctl enable --now ${service}`);
    await run(heredocCommand('mysql --user=root', mysqlSetupSql(database.name, database.user)), {
      secret: database.password,
    });
  };

  desc('Installs MySQL');
  task('provision:mysql', () => provisionMysql('mysql-server', 'mysql')).verbose();

  desc('Installs MariaDB');
  task('provision:mariadb', () => provisionMysql('mariadb-server', 'mariadb')).verbose();

  desc('Installs PostgreSQL');
  task('provision:postgresql', async () => {
    await asProvisionUser();
    const database = await databaseSettings();
    if (!database) {
      return;
    }
    await apt('install -y postgresql postgresql-contrib');
    await run('systemctl enable --now postgresql');
    await run(
      heredocCommand(
        'runuser -u postgres -- psql -v ON_ERROR_STOP=1',
        postgresSetupSql(database.name, database.user)
      ),
      { secret: database.password }
    );
  }).verbose();

  desc('Configures the web server');
  task('provision:server', async () => {
    await asProvisionUser();
    await run('mkdir -p /var/deployer');
    await run(writeFileCommand('/var/deployer/unavailable.html', UNAVAILABLE_PAGE));
    await run('chmod 755 /var/deployer && chmod 644 /var/deployer/unavailable.html');
    await run('systemctl enable --now caddy');
  }).oncePerNode();

  desc('Configures the website in Caddy');
  task('provision:website', async () => {
    await asProvisionUser();

    const root = await deployPath();
    const quotedRoot = escapeShellArg(root);
    const caddyfile = renderCaddyfile({
      domain: assertDomain(await get<string>('domain')),
      deployPath: root,
      appPort: assertPort(await get<number>('app_port')),
    });

    await run(`mkdir -p ${quotedRoot}/log`);
    await run(`chown ${DEPLOYER_USER}:${DEPLOYER_USER} ${quotedRoot}`);
    // Caddy writes the access log, so the log folder belongs to the caddy group.
    await run(`chown ${DEPLOYER_USER}:caddy ${quotedRoot}/log && chmod 775 ${quotedRoot}/log`);

    const restore = become(DEPLOYER_USER);
    try {
      const file = `${quotedRoot}/Caddyfile`;
      if (await test(`[ -f ${file} ]`)) {
        await run(writeFileCommand(`${file}.new`, caddyfile));
        const diff = await run(`diff -U5 ${file} ${file}.new`, { nothrow: true });
        if (diff.trim() === '') {
          await run(`rm ${file}.new`);
        } else {
          await info('found Caddyfile changes');
          await writeln(`\n${diff}`);
          const answer = await askChoice('Which Caddyfile to keep?', ['old', 'new'], 'old');
          await run(answer === 'old' ? `rm ${file}.new` : `mv ${file}.new ${file}`);
        }
      } else {
        await run(writeFileCommand(file, caddyfile));
      }
    } finally {
      restore();
    }

    const importLine = `import ${root}/Caddyfile`;
    if (!(await test(`grep -qxF ${escapeShellArg(importLine)} /etc/caddy/Caddyfile`))) {
      await run(`echo ${escapeShellArg(importLine)} >> /etc/caddy/Caddyfile`);
    }
    await run(CADDY_VALIDATE);
    await run('systemctl reload caddy || systemctl restart caddy');

    await info('website {{domain}} configured');
  }).limit(1);

  desc('Creates the systemd service that runs Strapi');
  task('provision:service', async () => {
    await asProvisionUser();

    const serviceName = assertServiceName(await get<string>('service_name'));
    const systemctl = await run('command -v systemctl');
    const unit = renderSystemdUnit({
      serviceName,
      domain: assertDomain(await get<string>('domain')),
      // A custom current_path is where deploy:symlink points, so the service starts there.
      currentPath: resolveDeployPath(assertPath(await get<string>('current_path'), 'current_path')),
      npm: await run('command -v npm'),
      nodeEnv: await get<string>('node_env', 'production'),
    });

    await run(writeFileCommand(`/etc/systemd/system/${serviceName}.service`, unit));
    await run('systemctl daemon-reload');
    // Enabled now, started by the first deploy's restart_command.
    await run(`systemctl enable ${serviceName}`);

    // A broken sudoers file breaks sudo, so it is checked before it goes in place.
    const sudoers = sudoersFile(serviceName);
    await run(writeFileCommand(`${sudoers}.tmp`, renderSudoers(serviceName, systemctl)));
    await run(
      `visudo -cf ${sudoers}.tmp && chmod 440 ${sudoers}.tmp && mv ${sudoers}.tmp ${sudoers}`
    );

    await info(
      `service ${serviceName} created. Set restart_command to "sudo systemctl restart ${serviceName}".`
    );
  }).oncePerNode();

  desc('Creates the shared .env file with new secrets');
  task('provision:env', async () => {
    await asProvisionUser();

    const file = await sharedEnvFile();
    const quotedFile = escapeShellArg(file);
    if (await test(`[ -s ${quotedFile} ]`)) {
      await info(`${file} already exists: it stays as it is`);
      return;
    }

    const content = renderEnvFile({
      appPort: assertPort(await get<number>('app_port')),
      domain: assertDomain(await get<string>('domain')),
      secrets: generateSecrets(),
      database: await databaseSettings(),
    });

    const restore = become(DEPLOYER_USER);
    try {
      await run(`mkdir -p ${escapeShellArg(path.posix.dirname(file))}`);
      await run(`umask 077 && ${writeFileCommand(quotedFile, '%secret%')}`, { secret: content });
    } finally {
      restore();
    }

    await info(`created ${file}`);
  }).limit(1);

  desc('Checks that the provision worked');
  task('provision:verify', async () => {
    await asProvisionUser();
    const serviceName = assertServiceName(await get<string>('service_name'));

    await run(CADDY_VALIDATE);
    await run('systemctl is-active --quiet caddy');
    await run(`systemctl is-enabled --quiet ${serviceName}`);
    await run(`test -s ${escapeShellArg(await sharedEnvFile())}`);
    await run(`runuser -u ${DEPLOYER_USER} -- bash -lc 'node --version && corepack --version'`);

    await info('provisioned successfully');
  });

  desc('Shows the access log');
  task('logs:access', async () => {
    await run(`tail -f ${escapeShellArg(await deployPath())}/log/access.log`, {
      realTimeOutput: true,
      timeout: null,
    });
  });

  desc('Shows the Caddy log');
  task('logs:caddy', async () => {
    await run('journalctl -u caddy -f', { realTimeOutput: true, timeout: null });
  });

  desc('Shows the Strapi service log');
  task('logs:service', async () => {
    await run('journalctl -u {{service_name}} -f', { realTimeOutput: true, timeout: null });
  });
};
