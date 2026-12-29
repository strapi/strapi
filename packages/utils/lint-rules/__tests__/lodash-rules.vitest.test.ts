import { afterAll, describe, expect, test } from 'vitest';
import { createLintProbe } from './lint-probe';

const probe = createLintProbe();

afterAll(() => probe.cleanup());

const lintLines = (source: string) => probe.lintLines('strapi/no-restricted-lodash-calls', source);

describe('strapi/no-restricted-lodash-calls', () => {
  test('reports restricted methods on lodash bindings and lodash/<method> paths', () => {
    const source = [
      "import _ from 'lodash';",
      '_.map([1], String);',
      "_['map']([1], String);",
      "const l = require('lodash');",
      'l.map([1], String);',
      "const { map } = require('lodash');",
      "require('lodash').map([1], String);",
      "require('lodash/map.js');",
      "import('lodash/keys');",
      'export { map };',
    ].join('\n');

    expect(lintLines(source)).toEqual([2, 3, 5, 6, 7, 8, 9]);
  });

  test('reports the string and array helpers banned for imports', () => {
    const source = [
      "import * as _ from 'lodash';",
      "_.toLower('A');",
      '_.includes([1], 1);',
      "const { every } = require('lodash');",
      "require('lodash/trim');",
    ].join('\n');

    expect(lintLines(source)).toEqual([2, 3, 4, 5]);
  });

  test('ignores unrestricted lodash methods and non-lodash objects', () => {
    const source = [
      "import _ from 'lodash';",
      '_.reduce([1], (a, b) => a + b, 0);',
      '_.uniq([1]);',
      "require('lodash/reduce');",
      'const other = { map: () => [] };',
      'other.map();',
    ].join('\n');

    expect(lintLines(source)).toEqual([]);
  });
});
