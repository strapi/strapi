'use strict';

// Strict-off fixture parity: the strict-off parity fixtures
// (`tests-next/types/registries/fixtures/parity-*.ts`) compile against the merge base.
//
// A parity fixture is application code as it compiles on develop: each line it accepts and each
// `@ts-expect-error` is develop's behavior. `yarn test:types:registries` compiles the fixtures
// against the head, which catches a head that changes what an unchanged fixture exercises. It
// cannot catch a fixture edited to follow the head: a new `@ts-expect-error` on a narrowed `any`,
// an assertion rewritten to the narrowed type, a new fixture written from the head's behavior.
// This check compiles the same programs (`parityPrograms` and `applicationOptions` of
// `registries/harness.cjs`) against the declarations of the baseline: an error there is a fixture
// line that is not develop's behavior.
//
// The fixtures compile as files of the baseline folder, so their `@strapi/*` imports resolve in
// the baseline and every other package (expect-type) in the head checkout (programs.cjs). They
// compile without registry contracts: the fixtures of the head's packages declare contracts the
// merge base may not know. A parity fixture can therefore not use a type that only the head has.
//
// Usage: node tests-next/types/strict-off-parity/fixtures.cjs [baseline options of base.cjs]

const fs = require('node:fs');
const path = require('node:path');

const { parseOptions, resolveBaseline } = require('./base.cjs');
const { ts, createProgram } = require('./programs.cjs');
const { applicationOptions, fixture, parityPrograms } = require('../registries/harness.cjs');

// The folder of the baseline that the fixtures compile in. Nothing is written there.
const FOLDER = '__strict-off-fixtures__';

/**
 * Compiles each program (`{ strict, names }`, with `read(name)` the text of a fixture) against the
 * baseline folder. Returns the programs, each with its `errors` as `<fixture>(<line>,<column>):
 * error TS<code>: <message>` lines.
 */
function checkFixtureParity(
  baselineFolder,
  programs = parityPrograms(),
  read = (name) => fs.readFileSync(fixture(name), 'utf8')
) {
  // Real path: the baseline's own imports resolve through real paths (macOS `/var` is `/private/var`).
  const baseline = fs.realpathSync(baselineFolder);
  const directory = path.join(baseline, FOLDER);

  return programs.map(({ strict, names }) => {
    const files = new Map(names.map((name) => [path.join(directory, name), read(name)]));
    const program = createProgram(files, baseline, { ...applicationOptions, strict });
    const errors = ts.getPreEmitDiagnostics(program).map((diagnostic) => {
      const message = `error TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;

      if (diagnostic.file === undefined) return message;

      const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      const name = files.has(diagnostic.file.fileName)
        ? path.basename(diagnostic.file.fileName)
        : diagnostic.file.fileName;

      return `${name}(${line + 1},${character + 1}): ${message}`;
    });

    return { strict, names, errors };
  });
}

function main() {
  const started = Date.now();
  const { directory, description } = resolveBaseline(parseOptions());
  const programs = checkFixtureParity(directory);
  const failed = programs.filter(({ errors }) => errors.length > 0);
  const fixtures = new Set(programs.flatMap(({ names }) => names));
  const seconds = Math.round((Date.now() - started) / 100) / 10;

  console.log(`Baseline: ${description}`);
  console.log(
    `${fixtures.size} parity fixtures in ${programs.length} programs compiled against the baseline (${seconds}s)`
  );

  if (failed.length === 0) {
    console.log(
      'Strict-off fixture parity holds: the parity fixtures compile against the baseline.'
    );
    return;
  }

  for (const { strict, names, errors } of failed) {
    console.error(`FAILED strict: ${strict}, ${names.join(', ')}\n  ${errors.join('\n  ')}`);
  }
  console.error(
    `\nStrict-off fixture parity broken: ${failed.length} program(s) do not compile against the ` +
      'baseline. A parity fixture holds application code as it compiles on develop: an unused ' +
      '@ts-expect-error is an error develop does not report (the head narrowed a type: gate it ' +
      'with IsStrict), another error is code develop rejects or a type only the head has (move ' +
      'that check to a fixture that is not a parity one).'
  );
  process.exitCode = 1;
}

module.exports = { checkFixtureParity };

if (require.main === module) main();
