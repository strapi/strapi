'use strict';

// Consumer programs for registered contracts: each plain fixture compiles clean against the emitted
// declarations and real manifests, in the Bundler, Node10 and NodeNext resolutions. The fixtures
// list derives from the fixture files: a fixture whose first line is `// @program <files>` compiles
// after these files (`harness.cjs`, `plainFixtures`). Fixtures assert with expect-type:
// `expectTypeOf(lookup).toEqualTypeOf<T>()` checks identity: it rejects `any` at any depth and the
// error type. `.branded.toEqualTypeOf<T>()` accepts two types that are assignable to each other, and
// an `any` inside an array, a tuple, a parameter or a `Promise`: a fixture uses it only where the
// lookup is not identical to `T`, with a comment that names the difference. `toExtend` marks a
// check that is loose on purpose (with a comment), next to `.not.toBeAny()`.
// Build the packages first (`yarn test:ts` runs this file after the builds).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const { assertClean, baseOptions, compiler, plainFixtures, resolutions } = require('./harness.cjs');

const fixtures = plainFixtures();

test('plain fixtures are found', () => {
  // Proves the header parsing: a broken one would silently drop every fixture.
  if (fixtures.length < 40) throw new Error(`Only ${fixtures.length} plain fixtures found`);
});

test('every fixture file is in a program', () => {
  // A typo in a `// @program` header drops that fixture without a failure. A file is in a program
  // when it is a plain fixture, a file one compiles after, a strict-off parity fixture
  // (`program-shape.test.cjs` lists `parity-*.ts`), or named by `program-shape.test.cjs` or
  // `harness.cjs`.
  const plain = new Set(fixtures.flatMap(({ name, files }) => [name, ...files]));
  const composed = ['program-shape.test.cjs', 'harness.cjs']
    .map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8'))
    .join('\n');
  const unused = fs
    .readdirSync(path.join(__dirname, 'fixtures'), { withFileTypes: true })
    .filter((entry) => entry.isFile() === true)
    .map((entry) => entry.name)
    .filter(
      (name) =>
        plain.has(name) === false &&
        name.startsWith('parity-') === false &&
        composed.includes(`'${name}'`) === false
    );

  assert.deepEqual(unused, [], 'Fixture files that no program compiles');
});

for (const [resolution, resolutionOptions] of Object.entries(resolutions)) {
  const compile = compiler({ ...baseOptions, ...resolutionOptions });

  for (const { name, files, strict } of fixtures) {
    const program = [...files, name].join(', ');

    test(`${resolution}: ${program}`, () => {
      assertClean(compile([...files, name]), `${resolution}, ${program}`);
    });

    if (strict === true) {
      test(`${resolution}: ${program}, noPropertyAccessFromIndexSignature`, () => {
        assertClean(
          compile([...files, name], { noPropertyAccessFromIndexSignature: true }),
          `${resolution}, noPropertyAccessFromIndexSignature, ${program}`
        );
      });
    }
  }
}
