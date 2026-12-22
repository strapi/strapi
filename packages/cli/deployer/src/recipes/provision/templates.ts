import { randomBytes } from 'node:crypto';

/**
 * Pure helpers for the provision recipe: they validate config values and render the files that
 * provisioning writes on the server. They run no command, so unit tests cover them.
 */

/** The user that provisioning creates and that deploys and runs Strapi, as in Deployer. */
export const DEPLOYER_USER = 'deployer';

export const DB_TYPES = ['none', 'mysql', 'mariadb', 'postgresql'] as const;

export type DbType = (typeof DB_TYPES)[number];

export interface DatabaseSettings {
  type: Exclude<DbType, 'none'>;
  name: string;
  user: string;
  password: string;
}

/**
 * Reads `/etc/os-release` into a map: `NAME="Ubuntu"` becomes `{ NAME: 'Ubuntu' }`.
 */
export const parseOsRelease = (text: string): Record<string, string> => {
  const result: Record<string, string> = {};

  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) {
      result[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  }

  return result;
};

/** The oldest Ubuntu release that the provision recipe supports. */
export const MIN_UBUNTU_VERSION = 22;

/**
 * Why provisioning may not work on this system, or undefined when it is a supported Ubuntu.
 */
export const unsupportedSystemReason = (release: Record<string, string>): string | undefined => {
  if (release.NAME !== 'Ubuntu') {
    return `Only Ubuntu is supported, but this server runs ${release.NAME ?? 'an unknown system'}.`;
  }

  const major = Number.parseInt(release.VERSION_ID ?? '', 10);
  if (Number.isNaN(major) || major < MIN_UBUNTU_VERSION) {
    return `Ubuntu ${release.VERSION_ID ?? '(unknown version)'} is not supported. Use Ubuntu ${MIN_UBUNTU_VERSION}.04 or newer.`;
  }

  return undefined;
};

const fail = (message: string): never => {
  throw new Error(message);
};

/**
 * A database or user name. Only letters, digits and underscores, so it is safe in SQL and shell.
 */
export const assertIdentifier = (value: string, option: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value)
    ? value
    : fail(
        `The "${option}" option must contain only letters, digits and underscores, and must not start with a digit.`
      );

/**
 * A site address for Caddy: `example.com`, `cms.example.com:8443`, `http://example.com` or an IP.
 */
export const assertDomain = (value: string): string =>
  /^(https?:\/\/)?[A-Za-z0-9*._-]+(:\d{1,5})?$/.test(value)
    ? value
    : fail(`The "domain" option "${value}" is not a valid domain name.`);

/**
 * An absolute path, or one that starts with `~`, with no spaces or shell characters.
 */
export const assertPath = (value: string, option: string): string =>
  /^(~|\/)[A-Za-z0-9_./~-]*$/.test(value)
    ? value
    : fail(
        `The "${option}" option must be an absolute path made of letters, digits, ".", "_", "-" and "/".`
      );

export const assertServiceName = (value: string): string =>
  /^[A-Za-z0-9_-]+$/.test(value)
    ? value
    : fail('The "service_name" option must contain only letters, digits, "_" and "-".');

export const assertNodeVersion = (value: string | number): string =>
  /^\d+$/.test(String(value))
    ? String(value)
    : fail(`The "node_version" option must be a major version such as 22, not "${value}".`);

export const assertPort = (value: string | number): number => {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536
    ? port
    : fail(`The "app_port" option must be a port number, not "${value}".`);
};

/**
 * Passwords go into SQL, a shell heredoc and the .env file, so a few characters are refused.
 * The .env file holds values without quotes, and dotenv ends such a value at `#` and trims
 * spaces, so `#` and spaces at either end are refused too. A missing value (for example an unset
 * environment variable) is refused rather than turned into the text "undefined".
 */
export const assertPassword = (value: unknown, option: string): string => {
  if (typeof value !== 'string' || value === '') {
    return fail(`The "${option}" option is not set. Give it a non-empty string.`);
  }
  return !/['"\\\n\r`$#]/.test(value) && value === value.trim()
    ? value
    : fail(
        `The "${option}" option must not contain quotes, backslashes, "$", "\`", "#", line breaks, or spaces at either end.`
      );
};

/**
 * Turns `~/strapi` into `/home/deployer/strapi`. Provisioning runs as root, so `~` would
 * otherwise point to root's home.
 */
export const resolveDeployPath = (deployPath: string, user = DEPLOYER_USER): string => {
  if (deployPath === '~') {
    return `/home/${user}`;
  }
  return deployPath.startsWith('~/') ? `/home/${user}${deployPath.slice(1)}` : deployPath;
};

/**
 * Runs `command` with `content` on its standard input, through a quoted heredoc, so the shell
 * expands nothing in it.
 */
export const heredocCommand = (command: string, content: string): string => {
  const marker = `STRAPI_DEPLOYER_${randomBytes(6).toString('hex').toUpperCase()}`;
  const body = content.endsWith('\n') ? content : `${content}\n`;
  return `${command} <<'${marker}'\n${body}${marker}\n`;
};

/**
 * A shell command that writes `content` to `file`.
 */
export const writeFileCommand = (file: string, content: string): string =>
  heredocCommand(`cat > ${file}`, content);

/**
 * SQL that creates the MySQL or MariaDB database and a user that can only use it. The password
 * is the `%secret%` placeholder, so it never shows in the output.
 */
export const mysqlSetupSql = (name: string, user: string): string => {
  const hosts = ['localhost', '127.0.0.1'];
  return [
    `CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    ...hosts.flatMap((host) => [
      `CREATE USER IF NOT EXISTS '${user}'@'${host}' IDENTIFIED BY '%secret%';`,
      `ALTER USER '${user}'@'${host}' IDENTIFIED BY '%secret%';`,
      `GRANT ALL PRIVILEGES ON \`${name}\`.* TO '${user}'@'${host}';`,
    ]),
    'FLUSH PRIVILEGES;',
  ].join('\n');
};

/**
 * SQL for psql that creates the PostgreSQL user and a database it owns. Owning the database lets
 * Strapi create tables in the public schema on PostgreSQL 15 and newer.
 *
 * The names are double-quoted, so PostgreSQL keeps their case (the .env file uses them as given)
 * and accepts reserved words such as `user`. assertIdentifier allows no `"` in a name.
 */
export const postgresSetupSql = (name: string, user: string): string =>
  [
    'DO $$',
    'BEGIN',
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${user}') THEN`,
    `    CREATE ROLE "${user}" LOGIN PASSWORD '%secret%';`,
    '  ELSE',
    `    ALTER ROLE "${user}" WITH LOGIN PASSWORD '%secret%';`,
    '  END IF;',
    'END',
    '$$;',
    `SELECT 'CREATE DATABASE "${name}" OWNER "${user}"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${name}')\\gexec`,
  ].join('\n');

export interface CaddyfileOptions {
  domain: string;
  deployPath: string;
  appPort: number;
}

/**
 * The site's Caddyfile: HTTPS, compression, a reverse proxy to Strapi and an access log. When
 * Strapi is not running, Caddy shows the page that `provision:server` writes.
 */
export const renderCaddyfile = ({ domain, deployPath, appPort }: CaddyfileOptions): string =>
  `${domain} {
  encode zstd gzip
  reverse_proxy 127.0.0.1:${appPort}

  log {
    output file ${deployPath}/log/access.log {
      mode 0644
    }
  }

  handle_errors {
    @unavailable expression \`{http.error.status_code} in [502, 503]\`
    rewrite @unavailable /unavailable.html
    file_server {
      root /var/deployer
    }
  }
}
`;

export interface SystemdUnitOptions {
  serviceName: string;
  domain: string;
  /** The resolved `current_path`: the symlink to the live release. */
  currentPath: string;
  npm: string;
  nodeEnv: string;
  user?: string;
}

/**
 * A systemd service that runs `npm run start` in the current release. The working directory is
 * the `current_path` symlink, so a restart after a deploy starts the new release.
 */
export const renderSystemdUnit = ({
  serviceName,
  domain,
  currentPath,
  npm,
  nodeEnv,
  user = DEPLOYER_USER,
}: SystemdUnitOptions): string =>
  `# Created by strapi dep provision.
[Unit]
Description=Strapi ${serviceName} (${domain})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${user}
Group=${user}
WorkingDirectory=${currentPath}
Environment=NODE_ENV=${nodeEnv}
ExecStart=${npm} run start
Restart=always
RestartSec=5
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
`;

/**
 * Lets the deployer user start, stop, restart and read the status of the service without a
 * password, so `restart_command` can be `sudo systemctl restart <service>`.
 */
export const renderSudoers = (
  serviceName: string,
  systemctl: string,
  user = DEPLOYER_USER
): string => {
  const commands = ['start', 'stop', 'restart', 'status'].map(
    (action) => `${systemctl} ${action} ${serviceName}`
  );
  return `# Created by strapi dep provision.\n${user} ALL=(root) NOPASSWD: ${commands.join(', ')}\n`;
};

/** The sudoers file for a service. sudo ignores files in /etc/sudoers.d that contain a dot. */
export const sudoersFile = (serviceName: string) => `/etc/sudoers.d/strapi-${serviceName}`;

export interface StrapiSecrets {
  APP_KEYS: string;
  API_TOKEN_SALT: string;
  ADMIN_JWT_SECRET: string;
  TRANSFER_TOKEN_SALT: string;
  JWT_SECRET: string;
  ENCRYPTION_KEY: string;
}

/**
 * New random values for the secrets that a Strapi project reads from its .env file.
 */
export const generateSecrets = (random: (size: number) => Buffer = randomBytes): StrapiSecrets => {
  const value = () => random(16).toString('base64');
  return {
    APP_KEYS: [value(), value(), value(), value()].join(','),
    API_TOKEN_SALT: value(),
    ADMIN_JWT_SECRET: value(),
    TRANSFER_TOKEN_SALT: value(),
    JWT_SECRET: value(),
    ENCRYPTION_KEY: value(),
  };
};

/** A database password, for when the user gives none. Hex, so it needs no quoting anywhere. */
export const generatePassword = (random: (size: number) => Buffer = randomBytes): string =>
  random(24).toString('hex');

const databaseEnv = (database: DatabaseSettings | undefined): Record<string, string> => {
  if (!database) {
    return { DATABASE_CLIENT: 'sqlite', DATABASE_FILENAME: '.tmp/data.db' };
  }

  const postgres = database.type === 'postgresql';
  return {
    DATABASE_CLIENT: postgres ? 'postgres' : 'mysql',
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: postgres ? '5432' : '3306',
    DATABASE_NAME: database.name,
    DATABASE_USERNAME: database.user,
    DATABASE_PASSWORD: database.password,
    DATABASE_SSL: 'false',
  };
};

export interface EnvFileOptions {
  appPort: number;
  domain: string;
  secrets: StrapiSecrets;
  database?: DatabaseSettings;
}

/**
 * The shared .env file of a new site. Strapi listens on 127.0.0.1 only: Caddy is the only way in.
 */
export const renderEnvFile = ({ appPort, domain, secrets, database }: EnvFileOptions): string => {
  const values: Record<string, string> = {
    HOST: '127.0.0.1',
    PORT: String(appPort),
    PUBLIC_URL: /^https?:\/\//.test(domain) ? domain : `https://${domain}`,
    ...secrets,
    ...databaseEnv(database),
  };

  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  return `# Created by strapi dep provision. Strapi reads this file when it starts.\n${lines.join('\n')}\n`;
};

/**
 * Reads one value from the text of a .env file, without quotes.
 */
export const readEnvValue = (text: string, key: string): string | undefined => {
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match && match[1] === key) {
      return match[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  return undefined;
};

/**
 * The page Caddy shows when Strapi does not answer: before the first deploy, or while it restarts.
 */
export const UNAVAILABLE_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Service unavailable</title>
  <style>
    body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; color: #32324d; }
    main { text-align: center; padding: 2rem; }
  </style>
</head>
<body>
  <main>
    <h1>Service unavailable</h1>
    <p>The site is starting or has not been deployed yet. Try again in a moment.</p>
  </main>
</body>
</html>
`;
