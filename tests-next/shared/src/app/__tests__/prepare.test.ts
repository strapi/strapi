import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { buildAdmin as buildAdminMock } from '../build';
import { generateApp as generateAppMock, type App } from '../generate';
import { prepareApp } from '../prepare';

/**
 * prepareApp's reuse decisions: which of generateApp and buildAdmin run, and when the marker is
 * written. Both are mocked (no app is generated, no admin is built); the fingerprints are real.
 * The app fingerprint reads create-strapi-app's `dist`, so `yarn build` runs first.
 */

const MARKER_FILE = '.tests-app.json';

interface Marker {
  app: string;
  admin: string;
}

/** A temporary repo: the apps folder and the `packages/<group>/<pkg>/dist` the admin hash reads. */
const tmp = vi.hoisted(() => ({ root: '', apps: '', repo: '' }));

/** generate, beforeBuild and build, in call order, each with the marker as it was when it ran. */
const calls = vi.hoisted(
  () => [] as Array<{ step: 'generate' | 'beforeBuild' | 'build'; marker: unknown }>
);

const markerPath = (app: App) => path.join(app.dir, MARKER_FILE);

const readMarker = (app: App): Marker | undefined =>
  fs.existsSync(markerPath(app)) ? JSON.parse(fs.readFileSync(markerPath(app), 'utf8')) : undefined;

const fakePaths = (name: string): App => {
  const dir = path.join(tmp.apps, name);
  return { name, dir, dbFile: path.join(dir, '.tmp', 'data.db') };
};

vi.mock('../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config')>();
  return {
    ...actual,
    get REPO_ROOT() {
      return tmp.repo;
    },
  };
});

vi.mock('../generate', () => ({
  appPaths: (name: string) => fakePaths(name),
  // Like the real one: deletes the app folder and writes a fresh app.
  generateApp: vi.fn(async ({ name }: { name: string }) => {
    const app = fakePaths(name);
    calls.push({ step: 'generate', marker: readMarker(app) });
    fs.rmSync(app.dir, { recursive: true, force: true });
    fs.mkdirSync(app.dir, { recursive: true });
    fs.writeFileSync(path.join(app.dir, 'package.json'), '{}');
    return app;
  }),
}));

vi.mock('../build', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build')>();
  return {
    ...actual,
    // hasAdminBuild stays real: it checks the `build/index.html` this mock writes.
    buildAdmin: vi.fn(async (app: App) => {
      calls.push({ step: 'build', marker: readMarker(app) });
      fs.mkdirSync(path.join(app.dir, 'build'), { recursive: true });
      fs.writeFileSync(path.join(app.dir, 'build', 'index.html'), '<html></html>');
    }),
  };
});

const generateApp = vi.mocked(generateAppMock);
const buildAdmin = vi.mocked(buildAdminMock);

const NAME = 'ui';
const app = () => fakePaths(NAME);
const distFile = () => path.join(tmp.repo, 'packages', 'core', 'admin', 'dist', 'index.js');

/** Runs prepareApp and returns the steps that ran, in order. */
const prepare = async (options: Omit<Parameters<typeof prepareApp>[0], 'name'> = {}) => {
  calls.length = 0;
  const result = await prepareApp({ name: NAME, ...options });
  return { ...result, steps: calls.map(({ step }) => step) };
};

/** An app a previous run prepared: generated, built, and its marker written. */
const preparedMarker = async () => {
  await prepare();
  const marker = readMarker(app());
  expect(marker).toBeDefined();
  return marker!;
};

beforeEach(() => {
  tmp.root = fs.mkdtempSync(path.join(os.tmpdir(), 'tests-shared-prepare-'));
  tmp.apps = path.join(tmp.root, 'apps');
  tmp.repo = path.join(tmp.root, 'repo');
  fs.mkdirSync(path.dirname(distFile()), { recursive: true });
  fs.writeFileSync(distFile(), 'export {};');
  // Not inherited from the shell that runs the tests.
  vi.stubEnv('TESTS_REGENERATE', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  fs.rmSync(tmp.root, { recursive: true, force: true });
});

describe('prepareApp', () => {
  test('without a marker, generates the app, builds the admin, then writes the marker', async () => {
    const result = await prepare();

    expect(result).toMatchObject({ generated: true, built: true });
    expect(result.steps).toEqual(['generate', 'build']);
    expect(generateApp).toHaveBeenCalledWith({ name: NAME });
    expect(buildAdmin).toHaveBeenCalledWith(app());
    // Neither step saw a marker: it is written after both.
    expect(calls.map(({ marker }) => marker)).toEqual([undefined, undefined]);
    expect(readMarker(app())).toEqual({ app: expect.any(String), admin: expect.any(String) });
  });

  test('reuses the app and the admin when nothing changed, and leaves the marker untouched', async () => {
    await preparedMarker();
    const before = fs.statSync(markerPath(app())).mtimeMs;

    const result = await prepare();

    expect(result).toMatchObject({ generated: false, built: false });
    expect(result.steps).toEqual([]);
    expect(fs.statSync(markerPath(app())).mtimeMs).toBe(before);
  });

  test('regenerates and rebuilds when the app fingerprint changed', async () => {
    const marker = await preparedMarker();
    const stale = { ...marker, app: 'stale' };
    fs.writeFileSync(markerPath(app()), JSON.stringify(stale));

    const result = await prepare();

    expect(result).toMatchObject({ generated: true, built: true });
    expect(result.steps).toEqual(['generate', 'build']);
    // generateApp deletes the app folder, the marker with it: the build sees none.
    expect(calls.map(({ marker: seen }) => seen)).toEqual([stale, undefined]);
    expect(readMarker(app())).toEqual(marker);
  });

  test('rebuilds the admin only when build/ is missing', async () => {
    const marker = await preparedMarker();
    fs.rmSync(path.join(app().dir, 'build'), { recursive: true });

    const result = await prepare();

    expect(result).toMatchObject({ generated: false, built: true });
    expect(result.steps).toEqual(['build']);
    expect(readMarker(app())).toEqual(marker);
  });

  describe('admin fingerprint', () => {
    test('rebuilds the admin only when a STRAPI_* env var changed', async () => {
      const marker = await preparedMarker();
      vi.stubEnv('STRAPI_ADMIN_TESTS_PREPARE', 'changed');

      const result = await prepare();

      expect(result).toMatchObject({ generated: false, built: true });
      expect(result.steps).toEqual(['build']);
      // The build saw the previous marker: the new one is written after it.
      expect(calls[0].marker).toEqual(marker);
      expect(readMarker(app())).toEqual({ app: marker.app, admin: expect.any(String) });
      expect(readMarker(app())!.admin).not.toBe(marker.admin);
    });

    test('ignores env vars outside STRAPI_*', async () => {
      await preparedMarker();
      vi.stubEnv('TESTS_PREPARE_OTHER', 'changed');

      expect((await prepare()).steps).toEqual([]);
    });

    test('rebuilds the admin only when a workspace package build changed', async () => {
      const marker = await preparedMarker();
      const later = new Date(fs.statSync(distFile()).mtimeMs + 60_000);
      fs.utimesSync(distFile(), later, later);

      const result = await prepare();

      expect(result).toMatchObject({ generated: false, built: true });
      expect(result.steps).toEqual(['build']);
      expect(readMarker(app())!.admin).not.toBe(marker.admin);
    });

    test('rebuilds the admin only when adminInputs changed', async () => {
      await prepare({ adminInputs: 'plugin@1.0.0' });
      const marker = readMarker(app())!;

      expect((await prepare({ adminInputs: 'plugin@1.0.0' })).steps).toEqual([]);

      const result = await prepare({ adminInputs: 'plugin@1.1.0' });

      expect(result).toMatchObject({ generated: false, built: true });
      expect(result.steps).toEqual(['build']);
      expect(readMarker(app())).toEqual({ app: marker.app, admin: expect.any(String) });
      expect(readMarker(app())!.admin).not.toBe(marker.admin);
    });

    test('rebuilds the admin only when a workspace package build gained a file', async () => {
      const marker = await preparedMarker();
      const added = path.join(path.dirname(distFile()), 'added.js');
      fs.writeFileSync(added, 'export {};');
      const same = fs.statSync(distFile()).mtime;
      // Same newest mtime: only the file count changes.
      fs.utimesSync(added, same, same);

      const result = await prepare();

      expect(result.steps).toEqual(['build']);
      expect(readMarker(app())!.admin).not.toBe(marker.admin);
    });
  });

  test('beforeBuild runs on the app after its generation and before the build, and on a reused app', async () => {
    const beforeBuild = vi.fn((prepared: App) => {
      calls.push({ step: 'beforeBuild', marker: readMarker(prepared) });
    });

    expect((await prepare({ beforeBuild })).steps).toEqual(['generate', 'beforeBuild', 'build']);
    expect(beforeBuild).toHaveBeenCalledWith(app());

    expect((await prepare({ beforeBuild })).steps).toEqual(['beforeBuild']);
  });

  test('TESTS_REGENERATE=true regenerates and rebuilds a reusable app', async () => {
    const marker = await preparedMarker();
    vi.stubEnv('TESTS_REGENERATE', 'true');

    const result = await prepare();

    expect(result).toMatchObject({ generated: true, built: true });
    expect(result.steps).toEqual(['generate', 'build']);
    expect(readMarker(app())).toEqual(marker);
  });

  test('admin: false generates without building, then admin: true builds without regenerating', async () => {
    const withoutAdmin = await prepare({ admin: false });

    expect(withoutAdmin).toMatchObject({ generated: true, built: false });
    expect(withoutAdmin.steps).toEqual(['generate']);
    const marker = readMarker(app());
    expect(marker).toEqual({ app: expect.any(String), admin: '' });

    const withAdmin = await prepare({ admin: true });

    expect(withAdmin).toMatchObject({ generated: false, built: true });
    expect(withAdmin.steps).toEqual(['build']);
    expect(calls[0].marker).toEqual(marker);
    expect(readMarker(app())).toEqual({ app: marker!.app, admin: expect.any(String) });
    expect(readMarker(app())!.admin).not.toBe('');

    // Prepared now: the next run reuses both.
    expect((await prepare()).steps).toEqual([]);
  });

  test('a run interrupted by a failed build writes no marker, so the next run starts over', async () => {
    buildAdmin.mockRejectedValueOnce(new Error('build failed'));

    await expect(prepareApp({ name: NAME })).rejects.toThrow('build failed');
    expect(readMarker(app())).toBeUndefined();

    const result = await prepare();

    expect(result.steps).toEqual(['generate', 'build']);
    expect(readMarker(app())).toBeDefined();
  });
});
