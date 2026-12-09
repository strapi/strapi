import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createStrapiAppBin, strapiBin } from '@strapi/tests-shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { run, type RunResult } from '../helpers';

/**
 * A new TypeScript project ships `typescript.strictTypes: false`, and the application opts in by
 * setting it to `true`. `strapi build` compiles the server with diagnostics enforced
 * (`noEmitOnError: true` in the templates), so a scaffolded project must type-check with zero
 * diagnostics once its types are generated, with strict types off and on.
 *
 * Projects are scaffolded without installing dependencies; their `node_modules` links to the
 * monorepo's, so `@strapi/*` resolve to the built workspace packages.
 */

const repoNodeModules = path.resolve(__dirname, '../../../../node_modules');
const tscBin = path.join(repoNodeModules, 'typescript', 'bin', 'tsc');

const baseScaffoldArgs = ['--non-interactive', '--no-install', '--no-git-init'];

const BASE_ARTIFACTS = ['contentTypes.d.ts', 'components.d.ts'];
const STRICT_ARTIFACTS = [
  'strict.d.ts',
  'plugins.d.ts',
  'services.ts',
  'controllers.ts',
  'policies.ts',
  'middlewares.ts',
];

const TS_TEMPLATES = [
  { template: 'vanilla', args: [] },
  { template: 'example', args: ['--example'] },
];

/** Each step is killed after this long, so a hanging step fails with its output. */
const STEP_TIMEOUT_MS = 5 * 60 * 1000;

/** Scaffold, type generation and a full type-check of the project, twice for strict types on. */
const TEST_TIMEOUT_MS = 10 * 60 * 1000;

const env = { ...process.env, STRAPI_TELEMETRY_DISABLED: 'true', FORCE_COLOR: '0' };

const projectDirs: string[] = [];

/** Outside the repo, so the CLI doesn't see the monorepo's Yarn workspace. */
const mkProjectDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-csa-strict-types-test-'));
  projectDirs.push(dir);
  return dir;
};

/** Fails with the step's output, so that a failure lists the errors or diagnostics. */
const expectSuccess = (step: string, result: RunResult) => {
  expect(result.code, `${step}:\n${result.output}`).toBe(0);
};

const scaffold = async (projectDir: string, args: string[]) => {
  expectSuccess(
    'create-strapi-app',
    await run(createStrapiAppBin(), [projectDir, ...baseScaffoldArgs, ...args], {
      cwd: os.tmpdir(),
      env,
      timeout: STEP_TIMEOUT_MS,
    })
  );

  // Without install, the scaffold leaves an empty node_modules directory
  const nodeModules = path.join(projectDir, 'node_modules');
  if (fs.existsSync(nodeModules) === true) {
    fs.rmdirSync(nodeModules);
  }
  fs.symlinkSync(repoNodeModules, nodeModules, 'dir');
};

const readTypeScriptConfig = (projectDir: string) =>
  fs.readFileSync(path.join(projectDir, 'config', 'typescript.ts'), 'utf8');

const enableStrictTypes = (projectDir: string) => {
  const config = readTypeScriptConfig(projectDir);

  expect(config).toContain('strictTypes: false');

  fs.writeFileSync(
    path.join(projectDir, 'config', 'typescript.ts'),
    config.replace('strictTypes: false', 'strictTypes: true')
  );
};

const generateTypes = async (projectDir: string) => {
  expectSuccess(
    'strapi ts:generate-types',
    await run(strapiBin(), ['ts:generate-types'], {
      cwd: projectDir,
      env,
      timeout: STEP_TIMEOUT_MS,
    })
  );
};

const typeCheck = async (projectDir: string) => {
  expectSuccess(
    'tsc',
    await run(tscBin, ['-p', 'tsconfig.json', '--noEmit'], {
      cwd: projectDir,
      env,
      timeout: STEP_TIMEOUT_MS,
    })
  );
};

const generatedFiles = (projectDir: string) =>
  fs.readdirSync(path.join(projectDir, 'types', 'generated'));

const removeProject = (projectDir: string) => {
  // Unlink first so that the removal never walks into the monorepo's node_modules
  const nodeModules = path.join(projectDir, 'node_modules');
  if (fs.lstatSync(nodeModules, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    fs.unlinkSync(nodeModules);
  }
  fs.rmSync(projectDir, { recursive: true, force: true });
};

describe('create-strapi-app strict types', () => {
  beforeAll(() => {
    const strapiDist = path.join(path.dirname(strapiBin()), '..', 'dist', 'cli.js');
    const csaDist = path.join(path.dirname(createStrapiAppBin()), '..', 'dist');
    for (const built of [strapiDist, csaDist]) {
      if (fs.existsSync(built) === false) {
        throw new Error(`${built} is missing; build the monorepo first`);
      }
    }
  });

  afterAll(() => {
    for (const dir of projectDirs) {
      removeProject(dir);
    }
  });

  it.each(TS_TEMPLATES)(
    'the $template template keeps strict types off by default and compiles',
    async ({ args }) => {
      const projectDir = mkProjectDir();

      await scaffold(projectDir, args);

      const config = readTypeScriptConfig(projectDir);
      expect(config).toContain('strictTypes: false');
      expect(config).not.toContain('strictTypes: true');

      await generateTypes(projectDir);

      const files = generatedFiles(projectDir);

      expect(files).toEqual(expect.arrayContaining(BASE_ARTIFACTS));
      for (const artifact of STRICT_ARTIFACTS) {
        expect(files).not.toContain(artifact);
      }

      await typeCheck(projectDir);
    },
    TEST_TIMEOUT_MS
  );

  it.each(TS_TEMPLATES)(
    'the $template template compiles with strict types after setting strictTypes to true',
    async ({ args }) => {
      const projectDir = mkProjectDir();

      await scaffold(projectDir, args);
      enableStrictTypes(projectDir);
      await generateTypes(projectDir);

      expect(generatedFiles(projectDir)).toEqual(
        expect.arrayContaining([...BASE_ARTIFACTS, ...STRICT_ARTIFACTS])
      );

      await typeCheck(projectDir);
    },
    TEST_TIMEOUT_MS
  );
});
