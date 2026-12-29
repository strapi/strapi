import { afterAll, describe, expect, test } from 'vitest';
import { createLintProbe } from './lint-probe';

const probe = createLintProbe();

afterAll(() => probe.cleanup());

const lintLines = (source: string) => probe.lintLines('no-restricted-imports', source);

const nativeStringArrayHelpers = [
  'toLower',
  'toUpper',
  'trim',
  'trimStart',
  'trimEnd',
  'padEnd',
  'padStart',
  'includes',
  'every',
];

describe('no-restricted-imports for lodash string and array helpers', () => {
  test.each(nativeStringArrayHelpers)('reports %s as a named, deep and deep .js import', (name) => {
    const source = [
      `import { ${name} } from 'lodash';`,
      `import a from 'lodash/${name}';`,
      `import b from 'lodash/${name}.js';`,
    ].join('\n');

    expect(lintLines(source)).toEqual([1, 2, 3]);
  });

  test('keeps reporting the older lodash named-import bans', () => {
    const source = ["import { isArray } from 'lodash';", "import { forEach } from 'lodash';"].join(
      '\n'
    );

    expect(lintLines(source)).toEqual([1, 2]);
  });

  test('ignores unrestricted lodash imports', () => {
    const source = ["import { reduce } from 'lodash';", "import uniq from 'lodash/uniq';"].join(
      '\n'
    );

    expect(lintLines(source)).toEqual([]);
  });
});
