#!/usr/bin/env node

/**
 * Fails when a change adds (or renames) a test at a legacy path that no test runner reads, so the
 * test would never run: a test named like the legacy API, E2E or CLI suites of /tests, or any file
 * under /tests-next, which is now /tests. A file under /tests-next fails even when the change does
 * not add it, so one that reached the base branch fails every pull request until it is moved.
 *
 * Usage:
 *   node scripts/check-legacy-test-paths.mjs <base> [<head>]   # files added in <base>...<head>
 */

import { execFileSync } from 'child_process';

const SKILL = '.ai/skills/test-suites-migration/SKILL.md';

const LEGACY_PATHS = [
  {
    matches: (file) => file.startsWith('tests/api/') && /\.(test|spec)\.api\.(js|ts)$/.test(file),
    message: () =>
      'This is a legacy API test: the api suite runs only *.api-test.ts files, so it would never run. ' +
      `Move it to tests/api/tests (*.api-test.ts): see ${SKILL} and tests/api/README.md.`,
  },
  {
    matches: (file) =>
      file.startsWith('tests/e2e/tests/') ||
      (file.startsWith('tests/e2e/') && /\.spec\.(js|ts)$/.test(file)),
    message: () =>
      'tests/e2e has no test runner anymore, so this file would never run. ' +
      `Move it to tests/ui/tests (*.ui-test.ts): see ${SKILL} and tests/ui/README.md.`,
  },
  {
    matches: (file) => file.startsWith('tests/cli/') && /\.test\.cli\.(js|ts)(\.snap)?$/.test(file),
    message: () =>
      'This is a legacy CLI test: the cli suite runs only *.cli-test.ts files, so it would never run. ' +
      `Move it to tests/cli/tests (*.cli-test.ts): see ${SKILL} and tests/cli/README.md.`,
  },
  {
    matches: (file) => file.startsWith('tests-next/'),
    message: (file) => {
      const target = file.replace(/^tests-next\//, 'tests/');
      return (
        'tests-next was renamed tests, so nothing runs, lints or type checks this file. ' +
        `Move it with \`git mv ${file} ${target}\`: see ${SKILL}.`
      );
    },
  },
];

const escapeData = (value) =>
  value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (value) => escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');

function addedFiles(base, head) {
  const output = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=AR', '-M', '-z', `${base}...${head}`],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  return output.split('\0').filter(Boolean);
}

function filesUnder(folder, head) {
  const output = execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', head, '--', folder], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return output.split('\0').filter(Boolean);
}

function main() {
  const [base, head = 'HEAD'] = process.argv.slice(2);
  if (!base) {
    console.error('Usage: node scripts/check-legacy-test-paths.mjs <base> [<head>]');
    process.exit(1);
  }

  const files = new Set([...addedFiles(base, head), ...filesUnder('tests-next/', head)]);
  const failures = [];
  for (const file of files) {
    const legacy = LEGACY_PATHS.find(({ matches }) => matches(file));
    if (legacy) {
      failures.push({ file, message: legacy.message(file) });
    }
  }

  if (failures.length === 0) {
    console.log(`No file added to a legacy test path in ${base}...${head}, none under tests-next.`);
    return;
  }

  for (const { file, message } of failures) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(
        `::error file=${escapeProperty(file)},title=Legacy test path::${escapeData(message)}`
      );
    } else {
      console.error(`${file}: ${message}`);
    }
  }
  console.error(`${failures.length} file(s) at a legacy test path.`);
  process.exit(1);
}

main();
