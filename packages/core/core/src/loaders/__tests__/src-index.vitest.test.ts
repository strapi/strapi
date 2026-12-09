import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Core } from '@strapi/types';

import loadSrcIndex from '../src-index';

// The runtime shapes `Core.Strapi['app']` describes with strict types (`Core.AppModule | undefined`):
// the loader stores only a module whose own keys are `register`, `bootstrap` and `destroy`, and
// leaves `strapi.app` unset without a `src/index` default export.
describe('src/index loader', () => {
  let distSrc: string;
  let root: string;

  const prepare = (source?: string) => {
    if (source !== undefined) {
      mkdirSync(distSrc, { recursive: true });
      writeFileSync(join(distSrc, 'index.js'), source);
    }

    const stopWithError = vi.fn();
    // A partial test double: the loader reads only `dirs.dist.src` and `stopWithError`
    const strapi = { dirs: { dist: { src: distSrc } }, stopWithError } as unknown as Core.Strapi;

    return { strapi, stopWithError };
  };

  const loadWith = (source?: string) => {
    const prepared = prepare(source);

    loadSrcIndex(prepared.strapi);

    return prepared;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'strapi-src-index-'));
    distSrc = join(root, 'src');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('stores a module of lifecycles', () => {
    const { strapi, stopWithError } = loadWith(
      'module.exports = { register() {}, bootstrap() {}, destroy() {} };'
    );

    expect(stopWithError).not.toHaveBeenCalled();
    expect(Object.keys(strapi.app ?? {})).toEqual(['register', 'bootstrap', 'destroy']);
  });

  test('stores the default export of a transpiled ES module', () => {
    const { strapi } = loadWith(
      'Object.defineProperty(exports, "__esModule", { value: true }); exports.helper = () => 1; exports.default = { bootstrap() {} };'
    );

    // Named exports never reach `strapi.app`
    expect(Object.keys(strapi.app ?? {})).toEqual(['bootstrap']);
  });

  test('stops the application on a key other than the lifecycles', () => {
    const { strapi, stopWithError } = prepare(
      'module.exports = { register() {}, helper() { return 1; } };'
    );

    // `stopWithError` exits the process; the loader rethrows when it returns
    expect(() => loadSrcIndex(strapi)).toThrow('this field has unspecified keys: helper');
    expect(stopWithError).toHaveBeenCalledWith({
      message: 'Invalid file `./src/index.js`: this field has unspecified keys: helper',
    });
    expect(strapi.app).toBeUndefined();
  });

  test('leaves strapi.app unset without a src directory', () => {
    const { strapi } = loadWith();

    expect(strapi.app).toBeUndefined();
  });

  test('leaves strapi.app unset without a src/index file', () => {
    mkdirSync(distSrc, { recursive: true });

    const { strapi } = loadWith();

    expect(strapi.app).toBeUndefined();
  });

  test('leaves strapi.app undefined without a default export', () => {
    const { strapi, stopWithError } = loadWith(
      'Object.defineProperty(exports, "__esModule", { value: true }); exports.helper = () => 1;'
    );

    expect(stopWithError).not.toHaveBeenCalled();
    expect(strapi.app).toBeUndefined();
  });
});
