#!/usr/bin/env node

/**
 * Fails when a change adds (or renames) a test into a legacy folder of /tests that no test runner
 * reads anymore: the test would never run. This check goes away when /tests is deleted.
 *
 * Usage:
 *   node scripts/check-legacy-test-paths.mjs <base> [<head>]   # files added in <base>...<head>
 */

import { execFileSync } from 'child_process';

const SKILL = '.ai/skills/test-suites-migration/SKILL.md';

const LEGACY_FOLDERS = [
  {
    folder: 'tests/api',
    matches: (file) => file.startsWith('tests/api/') && /\.(test|spec)\.api\.(js|ts)$/.test(file),
    replacement: 'tests-next/api (*.api-test.ts)',
    readme: 'tests-next/api/README.md',
  },
  {
    folder: 'tests/e2e',
    matches: (file) =>
      file.startsWith('tests/e2e/tests/') ||
      (file.startsWith('tests/e2e/') && /\.spec\.(js|ts)$/.test(file)),
    replacement: 'tests-next/ui (*.ui-test.ts)',
    readme: 'tests-next/ui/README.md',
  },
  {
    folder: 'tests/cli',
    matches: (file) => file.startsWith('tests/cli/'),
    replacement: 'tests-next/cli (*.cli-test.ts)',
    readme: 'tests-next/README.md',
  },
  {
    folder: 'tests/migration',
    matches: (file) => file.startsWith('tests/migration/'),
    replacement: 'tests-next/migration',
    readme: 'tests-next/migration/README.md',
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

function main() {
  const [base, head = 'HEAD'] = process.argv.slice(2);
  if (!base) {
    console.error('Usage: node scripts/check-legacy-test-paths.mjs <base> [<head>]');
    process.exit(1);
  }

  const failures = [];
  for (const file of addedFiles(base, head)) {
    const legacy = LEGACY_FOLDERS.find(({ matches }) => matches(file));
    if (legacy) {
      failures.push({
        file,
        message:
          `${legacy.folder} has no test runner anymore, so this file would never run. ` +
          `Add it to ${legacy.replacement} instead: see ${SKILL} and ${legacy.readme}.`,
      });
    }
  }

  if (failures.length === 0) {
    console.log(`No file added to a legacy test folder in ${base}...${head}.`);
    return;
  }

  for (const { file, message } of failures) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(
        `::error file=${escapeProperty(file)},title=Legacy test folder::${escapeData(message)}`
      );
    } else {
      console.error(`${file}: ${message}`);
    }
  }
  console.error(`${failures.length} file(s) added to a legacy test folder.`);
  process.exit(1);
}

main();
