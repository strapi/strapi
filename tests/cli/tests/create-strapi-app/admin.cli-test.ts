import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  appEnv,
  appPaths,
  createStrapiAppBin,
  databaseFromEnv,
  editionFromEnv,
  resetDatabase,
} from '@strapi/tests-shared';
import { afterAll, describe, expect, it } from 'vitest';

import { parseTable, run, runStrapi, strapiVersion, worker } from '../helpers';

const csaDir = path.join(path.dirname(createStrapiAppBin()), '..');

const app = appPaths(`csa-admin-${worker}`);
const database = databaseFromEnv();
const templateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-csa-admin-template-'));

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
 * in `APPS_DIR`, so `@strapi/*` resolves from the repo root. It runs with the env of the test
 * apps, so `admin:create-user` writes to the database of the suite, which `runStrapi` reads.
 */
const createProjectWithAdmin = (admin: { email: string; password: string; firstname: string }) => {
  const version = strapiVersion();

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
    env: appEnv(app, {
      database,
      edition: editionFromEnv(),
      testPlugin: false,
      fakeAiProvider: false,
    }),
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
    await resetDatabase(app, database);
    writeTemplateWithFakeStrapiScript();

    const result = await createProjectWithAdmin({
      email: 'csa-admin@strapi.io',
      password: 'Secret123',
      firstname: 'Kai',
    });

    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('Admin user created');

    const list = await runStrapi(app, ['admin:list-users'], { database });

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
