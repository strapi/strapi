import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { changedAppFiles, restoreAppFiles } from '../clone';
import type { App } from '../generate';

/**
 * restoreAppFiles puts a clone's `src` back to its template's after the Content-Type Builder
 * changed it: an edited schema, a new content type with its folders, a deleted file.
 */

let root: string;
let template: App;
let clone: App;

const app = (name: string): App => {
  const dir = path.join(root, name);
  return { name, dir, dbFile: path.join(dir, '.tmp', 'data.db') };
};

const write = (target: App, file: string, content: string) => {
  const full = path.join(target.dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

const read = (target: App, file: string) => fs.readFileSync(path.join(target.dir, file), 'utf8');

const SCHEMA = 'src/api/cat/content-types/cat/schema.json';
const ROUTES = 'src/api/cat/routes/cat.js';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tests-clone-'));
  template = app('ui');
  clone = app('ui-0');
  for (const target of [template, clone]) {
    write(target, SCHEMA, '{"attributes":{"name":{}}}');
    write(target, ROUTES, 'module.exports = {};');
    write(target, 'config/server.js', 'module.exports = {};');
  }
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('restoreAppFiles', () => {
  test('changes nothing when the clone has the template schema', () => {
    const before = fs.statSync(path.join(clone.dir, SCHEMA)).mtimeMs;

    expect(changedAppFiles(template, clone)).toEqual([]);
    expect(restoreAppFiles(template, clone)).toEqual([]);
    expect(fs.statSync(path.join(clone.dir, SCHEMA)).mtimeMs).toBe(before);
  });

  test('restores an edited and a deleted file, and removes a new content type', () => {
    write(clone, SCHEMA, '{"attributes":{"name":{},"extra":{}}}');
    fs.rmSync(path.join(clone.dir, ROUTES));
    write(clone, 'src/api/dog/content-types/dog/schema.json', '{}');
    write(clone, 'src/api/dog/routes/dog.js', '');

    expect(changedAppFiles(template, clone).sort()).toEqual(
      [
        'src/api/dog/content-types/dog/schema.json',
        'src/api/dog/routes/dog.js',
        ROUTES,
        SCHEMA,
      ].sort()
    );

    restoreAppFiles(template, clone);

    expect(changedAppFiles(template, clone)).toEqual([]);
    expect(read(clone, SCHEMA)).toBe('{"attributes":{"name":{}}}');
    expect(read(clone, ROUTES)).toBe('module.exports = {};');
    // The new content type's folders are gone, not only its files.
    expect(fs.existsSync(path.join(clone.dir, 'src/api/dog'))).toBe(false);
  });

  test('removes the migration of a renamed field', () => {
    write(template, 'database/migrations/.gitkeep', '');
    write(clone, 'database/migrations/.gitkeep', '');
    write(clone, 'database/migrations/2026.12.03T16.30.08.453.rename-fields.js', '');

    expect(restoreAppFiles(template, clone)).toEqual([
      'database/migrations/2026.12.03T16.30.08.453.rename-fields.js',
    ]);
    expect(fs.readdirSync(path.join(clone.dir, 'database/migrations'))).toEqual(['.gitkeep']);
  });

  test('leaves the folders outside src and database/migrations alone', () => {
    write(clone, 'config/server.js', 'changed');
    write(clone, 'types/generated/contentTypes.d.ts', 'generated');

    expect(restoreAppFiles(template, clone)).toEqual([]);
    expect(read(clone, 'config/server.js')).toBe('changed');
  });
});
