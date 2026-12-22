import { describe, expect, it } from 'vitest';

import {
  assertDomain,
  assertIdentifier,
  assertPassword,
  assertPath,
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
} from '../templates';

const OS_RELEASE = `PRETTY_NAME="Ubuntu 24.04.1 LTS"
NAME="Ubuntu"
VERSION_ID="24.04"
ID=ubuntu`;

describe('system check', () => {
  it('parses /etc/os-release', () => {
    expect(parseOsRelease(OS_RELEASE)).toMatchObject({
      NAME: 'Ubuntu',
      VERSION_ID: '24.04',
      ID: 'ubuntu',
    });
  });

  it('accepts Ubuntu 22.04 and newer', () => {
    expect(unsupportedSystemReason({ NAME: 'Ubuntu', VERSION_ID: '22.04' })).toBeUndefined();
    expect(unsupportedSystemReason({ NAME: 'Ubuntu', VERSION_ID: '24.04' })).toBeUndefined();
  });

  it('refuses other systems and older releases', () => {
    expect(unsupportedSystemReason({ NAME: 'Debian GNU/Linux', VERSION_ID: '12' })).toContain(
      'Only Ubuntu'
    );
    expect(unsupportedSystemReason({ NAME: 'Ubuntu', VERSION_ID: '20.04' })).toContain(
      'not supported'
    );
  });
});

describe('validation', () => {
  it('accepts plain identifiers and refuses SQL or shell characters', () => {
    expect(assertIdentifier('strapi_prod', 'db_name')).toBe('strapi_prod');
    expect(() => assertIdentifier("x'; DROP TABLE users; --", 'db_name')).toThrow('db_name');
    expect(() => assertIdentifier('1abc', 'db_name')).toThrow();
  });

  it('accepts domains, ports and schemes, and refuses Caddyfile syntax', () => {
    expect(assertDomain('cms.example.com')).toBe('cms.example.com');
    expect(assertDomain('http://cms.example.com:8080')).toBe('http://cms.example.com:8080');
    expect(() => assertDomain('example.com {\n  respond "hi"\n}')).toThrow('domain');
  });

  it('refuses passwords with quotes, dollars or line breaks', () => {
    expect(assertPassword('S3cure-pass_word!', 'db_password')).toBe('S3cure-pass_word!');
    for (const bad of ["it's", 'a"b', 'a$b', 'a\nb', 'a\\b', 'a`b', '']) {
      expect(() => assertPassword(bad, 'db_password')).toThrow('db_password');
    }
  });

  it('refuses passwords that dotenv would cut short in the unquoted .env file', () => {
    for (const bad of ['abc#def', ' abc', 'abc ', '\tabc']) {
      expect(() => assertPassword(bad, 'db_password')).toThrow('db_password');
    }
    expect(assertPassword('a b', 'db_password')).toBe('a b');
  });

  it('refuses a missing password instead of using the text "undefined"', () => {
    // .set('sudo_password', process.env.SUDO_PASSWORD) with the variable unset, or YAML null.
    for (const missing of [undefined, null, 42]) {
      expect(() => assertPassword(missing, 'sudo_password')).toThrow('sudo_password');
    }
  });

  it('accepts absolute and home paths only', () => {
    expect(assertPath('~/strapi', 'deploy_path')).toBe('~/strapi');
    expect(assertPath('/var/www/cms', 'deploy_path')).toBe('/var/www/cms');
    expect(() => assertPath('relative/path', 'deploy_path')).toThrow();
    expect(() => assertPath('/var/www/$(id)', 'deploy_path')).toThrow();
  });
});

describe('paths', () => {
  it('resolves ~ to the home of the deployer user', () => {
    expect(resolveDeployPath('~/strapi')).toBe('/home/deployer/strapi');
    expect(resolveDeployPath('~')).toBe('/home/deployer');
    expect(resolveDeployPath('/var/www/cms')).toBe('/var/www/cms');
  });

  it('names sudoers files without dots, which sudo would skip', () => {
    expect(sudoersFile('strapi')).toBe('/etc/sudoers.d/strapi-strapi');
  });
});

describe('heredocCommand', () => {
  it('quotes the marker, so the shell expands nothing in the content', () => {
    const command = heredocCommand('cat > /tmp/file', 'echo $HOME `id`');
    const [first, ...rest] = command.split('\n');
    const marker = /<<'(STRAPI_DEPLOYER_[0-9A-F]+)'$/.exec(first)?.[1];

    expect(marker).toBeDefined();
    expect(rest).toEqual(['echo $HOME `id`', marker, '']);
  });
});

describe('database SQL', () => {
  it('creates a MySQL user that can only use its own database', () => {
    const sql = mysqlSetupSql('strapi', 'cms');

    expect(sql).toContain('CREATE DATABASE IF NOT EXISTS `strapi` CHARACTER SET utf8mb4');
    expect(sql).toContain("CREATE USER IF NOT EXISTS 'cms'@'localhost' IDENTIFIED BY '%secret%';");
    expect(sql).toContain("GRANT ALL PRIVILEGES ON `strapi`.* TO 'cms'@'127.0.0.1';");
    expect(sql).not.toContain('*.*');
  });

  it('creates a PostgreSQL database owned by its user, and can run twice', () => {
    const sql = postgresSetupSql('strapi', 'cms');

    expect(sql).toContain("IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'cms')");
    expect(sql).toContain('CREATE ROLE "cms" LOGIN PASSWORD \'%secret%\';');
    expect(sql).toContain('ALTER ROLE "cms" WITH LOGIN PASSWORD \'%secret%\';');
    expect(sql).toContain('SELECT \'CREATE DATABASE "strapi" OWNER "cms"\' WHERE NOT EXISTS');
    expect(sql).toMatch(/\)\\gexec$/);
    expect(sql).not.toContain('\\\\gexec');
  });

  it('keeps the case of PostgreSQL names, so they match the .env file and a second run', () => {
    const sql = postgresSetupSql('MyApp', 'user');

    // The existence checks compare the exact names, and every statement quotes them.
    expect(sql).toContain("WHERE rolname = 'user'");
    expect(sql).toContain("WHERE datname = 'MyApp'");
    expect(sql).not.toMatch(/ROLE user\b/);
    expect(sql).toContain('CREATE DATABASE "MyApp" OWNER "user"');
  });
});

describe('rendered files', () => {
  it('renders a Caddyfile that proxies to Strapi', () => {
    const caddyfile = renderCaddyfile({
      domain: 'cms.example.com',
      deployPath: '/home/deployer/strapi',
      appPort: 1337,
    });

    expect(caddyfile).toMatch(/^cms\.example\.com \{\n/);
    expect(caddyfile).toContain('reverse_proxy 127.0.0.1:1337');
    expect(caddyfile).toContain('output file /home/deployer/strapi/log/access.log');
    expect(caddyfile).not.toContain('{{');
  });

  it('renders a systemd unit that runs the current release', () => {
    const unit = renderSystemdUnit({
      serviceName: 'strapi',
      domain: 'cms.example.com',
      currentPath: '/home/deployer/strapi/current',
      npm: '/usr/bin/npm',
      nodeEnv: 'production',
    });

    expect(unit).toContain('User=deployer');
    expect(unit).toContain('WorkingDirectory=/home/deployer/strapi/current');
    expect(unit).toContain('ExecStart=/usr/bin/npm run start');
    expect(unit).toContain('Environment=NODE_ENV=production');
    expect(unit).toContain('WantedBy=multi-user.target');
  });

  it('lets the deployer user control only its own service', () => {
    expect(renderSudoers('strapi', '/usr/bin/systemctl')).toContain(
      'deployer ALL=(root) NOPASSWD: /usr/bin/systemctl start strapi, /usr/bin/systemctl stop strapi, /usr/bin/systemctl restart strapi, /usr/bin/systemctl status strapi'
    );
  });

  it('generates different secrets every time', () => {
    const first = generateSecrets();
    const second = generateSecrets();

    expect(first.APP_KEYS.split(',')).toHaveLength(4);
    expect(first.JWT_SECRET).not.toBe(second.JWT_SECRET);
  });

  it('renders a .env file for PostgreSQL', () => {
    const env = renderEnvFile({
      appPort: 1337,
      domain: 'cms.example.com',
      secrets: generateSecrets(),
      database: { type: 'postgresql', name: 'strapi', user: 'cms', password: 'pw' },
    });

    expect(readEnvValue(env, 'HOST')).toBe('127.0.0.1');
    expect(readEnvValue(env, 'PUBLIC_URL')).toBe('https://cms.example.com');
    expect(readEnvValue(env, 'DATABASE_CLIENT')).toBe('postgres');
    expect(readEnvValue(env, 'DATABASE_PORT')).toBe('5432');
    expect(readEnvValue(env, 'DATABASE_PASSWORD')).toBe('pw');
    expect(readEnvValue(env, 'APP_KEYS')?.split(',')).toHaveLength(4);
  });

  it('uses the mysql client for MariaDB, and SQLite without a database server', () => {
    const secrets = generateSecrets();
    const mariadb = renderEnvFile({
      appPort: 1337,
      domain: 'http://cms.example.com',
      secrets,
      database: { type: 'mariadb', name: 'strapi', user: 'cms', password: 'pw' },
    });
    const sqlite = renderEnvFile({ appPort: 1337, domain: 'cms.example.com', secrets });

    expect(readEnvValue(mariadb, 'DATABASE_CLIENT')).toBe('mysql');
    expect(readEnvValue(mariadb, 'PUBLIC_URL')).toBe('http://cms.example.com');
    expect(readEnvValue(sqlite, 'DATABASE_CLIENT')).toBe('sqlite');
    expect(readEnvValue(sqlite, 'DATABASE_FILENAME')).toBe('.tmp/data.db');
  });
});

describe('readEnvValue', () => {
  it('reads quoted, exported and plain values', () => {
    const text = 'A=1\nexport B=\'two\'\nC="three"\n# D=4';

    expect(readEnvValue(text, 'A')).toBe('1');
    expect(readEnvValue(text, 'B')).toBe('two');
    expect(readEnvValue(text, 'C')).toBe('three');
    expect(readEnvValue(text, 'D')).toBeUndefined();
  });
});
