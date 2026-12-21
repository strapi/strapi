import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  COMPILE_TIMEOUT_MS,
  compileFixture,
} from '../../../modules/documents/params/filters/__tests__/compile-fixture.test.utils';

describe('Media formats with strict types', () => {
  test(
    'a populated media has typed formats when the upload file schema is registered',
    () => {
      const { status, signal, output } = compileFixture(
        path.join(__dirname, 'resources', 'media-formats')
      );

      expect({ status, signal }, output).toEqual({ status: 0, signal: null });
    },
    COMPILE_TIMEOUT_MS + 10_000
  );
});
