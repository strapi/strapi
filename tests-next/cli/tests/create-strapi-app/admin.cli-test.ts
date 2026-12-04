import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { appPaths, createStrapiAppBin, strapiBin } from '@strapi/tests-shared';
import { afterAll, describe, expect, it } from 'vitest';

import { parseTable, run, worker } from '../helpers';

const csaDir = path.join(path.dirname(createStrapiAppBin()), '..');

const app = appPaths(`csa-admin-${worker}`);
const templateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-csa-admin-template-'));

/**
 * The env of the runner without its `DATABASE_*` variables, so the app uses the SQLite database
 * of its `.env`, on every database the suite runs with.
 */
const appEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('DATABASE_'))
  ),
  STRAPI_TELEMETRY_DISABLED: 'true',
  NODE_ENV: 'development',
});

/**
 * The JavaScript template of create-strapi-app, with a `strapi` script that exits with 0 and does
 * nothing. `yarn strapi` and `pnpm strapi` run this script instead of the Strapi CLI.
 */
const writeTemplateWithFakeStrapiScript = () => {
  fs.cpSync(path.join(csaDir, 'templates', 'vanilla-js'), templateDir, { recursive: true });

  const pkgFile = path.join(templateDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  pkg.scripts.strapi = 'node -e ""';
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2));
};

/**
 * Runs `createStrapi` with an admin, as `--admin-email` does, but without the install: the app is
 * in `APPS_DIR`, so `@strapi/*` resolves from the repo root.
 */
const createProjectWithAdmin = (admin: { email: string; password: string; firstname: string }) => {
  const version = JSON.parse(
    fs.readFileSync(path.join(path.dirname(strapiBin()), '..', 'package.json'), 'utf8')
  ).version;

  const scope = {
    name: app.name,
    rootPath: app.dir,
    template: templateDir,
    packageManager: 'yarn',
    database: { client: 'sqlite', connection: { filename: '.tmp/data.db' } },
    strapiVersion: version,
    dependencies: {
      '@strapi/strapi': version,
      '@strapi/plugin-users-permissions': version,
    },
    installDependencies: false,
    runApp: false,
    gitInit: false,
    useTypescript: false,
    useExample: false,
    isQuickstart: false,
    invocation: 'ci',
    agentName: null,
    admin,
  };

  return run(path.join(__dirname, 'create-strapi.cjs'), [csaDir, JSON.stringify(scope)], {
    env: appEnv(),
  });
};

describe('create-strapi-app admin user', () => {
  afterAll(() => {
    fs.rmSync(templateDir, { recursive: true, force: true });
    fs.rmSync(app.dir, { recursive: true, force: true });
  });

  // A template `strapi` script that exits with 0 must not count as a created admin: the admin
  // must exist in the database of the project.
  it('creates the admin in the project database, whatever the strapi script of the template', async () => {
    fs.rmSync(app.dir, { recursive: true, force: true });
    writeTemplateWithFakeStrapiScript();

    const result = await createProjectWithAdmin({
      email: 'csa-admin@strapi.io',
      password: 'Secret123',
      firstname: 'Kai',
    });

    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('Admin user created');

    const list = await run(strapiBin(), ['admin:list-users'], { cwd: app.dir, env: appEnv() });

    expect(list.code, list.output).toBe(0);
    expect(parseTable(list.stdout)).toEqual([
      expect.objectContaining({
        Email: 'csa-admin@strapi.io',
        'First Name': 'Kai',
        Active: 'true',
        Roles: 'Super Admin',
      }),
    ]);
  });
});
