'use strict';

// Consumer programs for registered contracts: each plain fixture compiles clean against the emitted
// declarations and real manifests, in the Bundler, Node10 and NodeNext resolutions. The fixtures
// list derives from the fixture files: a fixture whose first line is `// @program <files>` compiles
// after these files (`harness.cjs`, `plainFixtures`). Fixtures assert with expect-type:
// `expectTypeOf(lookup).branded.toEqualTypeOf<T>()` is exact and rejects `any` and the error type;
// `toExtend` marks a check that is loose on purpose (with a comment), next to `.not.toBeAny()`.
// Build the packages first (`yarn test:ts` runs this file after the builds).

const { test } = require('node:test');

const { assertClean, baseOptions, compiler, plainFixtures, resolutions } = require('./harness.cjs');

const fixtures = plainFixtures();

test('plain fixtures are found', () => {
  // Proves the header parsing: a broken one would silently drop every fixture.
  if (fixtures.length < 40) throw new Error(`Only ${fixtures.length} plain fixtures found`);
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
