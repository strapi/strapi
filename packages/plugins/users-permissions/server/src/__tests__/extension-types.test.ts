import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

const TSC_PATH = require.resolve('typescript/bin/tsc');
const FIXTURE_PATH = path.join(__dirname, 'resources', 'extension-types.ts');
const TIMEOUT_MS = 60_000;

/** Compile the extension fixture against the built declarations of the plugin. */
const compileExtension = (module: string, moduleResolution: string, strict: boolean) => {
  const result = spawnSync(
    process.execPath,
    [
      TSC_PATH,
      '--module',
      module,
      '--moduleResolution',
      moduleResolution,
      '--strict',
      String(strict),
      '--target',
      'es2022',
      '--types',
      'node',
      '--esModuleInterop',
      '--skipLibCheck',
      '--noEmit',
      FIXTURE_PATH,
    ],
    { cwd: __dirname, encoding: 'utf8', timeout: TIMEOUT_MS }
  );

  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};

describe('users-permissions extension types', () => {
  test.each([
    { module: 'Node16', moduleResolution: 'Node16', strict: true },
    { module: 'Node16', moduleResolution: 'Node16', strict: false },
    { module: 'NodeNext', moduleResolution: 'NodeNext', strict: true },
    { module: 'NodeNext', moduleResolution: 'NodeNext', strict: false },
    { module: 'ESNext', moduleResolution: 'Bundler', strict: true },
    { module: 'ESNext', moduleResolution: 'Bundler', strict: false },
  ])(
    'a typed extension adds and wraps actions and pushes a route ($moduleResolution, strict: $strict)',
    ({ module, moduleResolution, strict }) => {
      const { status, output } = compileExtension(module, moduleResolution, strict);

      expect(status, output).toBe(0);
    },
    TIMEOUT_MS + 10_000
  );
});
