import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { importDefault } from '@strapi/utils';
import type { Core } from '@strapi/types';

import { defineApp } from '../define-app';
import loadSrcIndex from '../loaders/src-index';

vi.mock('@strapi/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@strapi/utils')>();

  return { ...actual, importDefault: vi.fn() };
});

describe('defineApp', () => {
  test('returns the module it receives', () => {
    const app = { register() {}, bootstrap() {} };

    expect(defineApp(app)).toBe(app);
  });

  describe('through the src/index loader', () => {
    let srcDir: string;

    beforeEach(() => {
      srcDir = mkdtempSync(join(tmpdir(), 'strapi-define-app-'));
      writeFileSync(join(srcDir, 'index.js'), '');
    });

    afterEach(() => {
      rmSync(srcDir, { recursive: true, force: true });
      vi.mocked(importDefault).mockReset();
    });

    test('passes the validation and becomes strapi.app', () => {
      const app = defineApp({ register() {}, bootstrap() {}, destroy() {} });
      vi.mocked(importDefault).mockReturnValue(app);

      const stopWithError = vi.fn();
      const strapi = { dirs: { dist: { src: srcDir } }, stopWithError } as unknown as Core.Strapi;

      loadSrcIndex(strapi);

      expect(stopWithError).not.toHaveBeenCalled();
      expect(strapi.app).toBe(app);
    });
  });
});
