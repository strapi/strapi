#!/usr/bin/env node

/**
 * Fails when a change adds (or renames) a file that no test runner collects:
 * anything under the deleted `tests/` folder, or a test under `tests-next` api, ui
 * or cli whose name does not use that suite's suffix.
 *
 * Usage:
 *   node scripts/check-legacy-test-paths.mjs <base> [<head>]   # files added in <base>...<head>
 */

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SKILL = '.ai/skills/test-suites-migration/SKILL.md';

const REMOVED_FOLDERS = [
  {
    prefix: 'tests/api/',
    replacement: 'tests-next/api (*.api-test.ts)',
    readme: 'tests-next/api/README.md',
  },
  {
    prefix: 'tests/e2e/',
    replacement: 'tests-next/ui (*.ui-test.ts)',
    readme: 'tests-next/ui/README.md',
  },
  {
    prefix: 'tests/cli/',
    replacement: 'tests-next/cli (*.cli-test.ts)',
    readme: 'tests-next/README.md',
  },
  {
    prefix: 'tests/migration/',
    replacement: 'tests-next/migration',
    readme: 'tests-next/migration/README.md',
  },
];

const SUITES = [
  {
    prefix: 'tests-next/api/',
    suffix: '.api-test.ts',
    readme: 'tests-next/api/README.md',
  },
  {
    prefix: 'tests-next/ui/',
    suffix: '.ui-test.ts',
    readme: 'tests-next/ui/README.md',
  },
  {
    prefix: 'tests-next/cli/',
    suffix: '.cli-test.ts',
    readme: 'tests-next/README.md',
  },
];

const TEST_NAME =
  /\.(?:(?:api|ui|cli)-test|(?:test|spec)(?:\.(?:api|ui|cli|e2e))?)\.[cm]?[jt]sx?$/;

const escapeData = (value) =>
  value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (value) => escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');

/**
 * @param {string} file repo-relative path using `/`
 * @returns {{ title: string, message: string } | null}
 */
export function uncollectedTest(file) {
  if (file.startsWith('tests/')) {
    const removed = REMOVED_FOLDERS.find(({ prefix }) => file.startsWith(prefix));
    if (removed) {
      return {
        title: 'Removed test folder',
        message:
          `${removed.prefix.slice(0, -1)} has no test runner anymore, ` +
          `so this file would never run. ` +
          `Add it to ${removed.replacement} instead: see ${SKILL} and ${removed.readme}.`,
      };
    }
    return {
      title: 'Removed test folder',
      message:
        `tests/ was removed, so this file would never run. ` +
        `Add the test under tests-next instead: see ${SKILL}.`,
    };
  }

  const suite = SUITES.find(({ prefix }) => file.startsWith(prefix));
  if (suite && TEST_NAME.test(file) && !file.endsWith(suite.suffix)) {
    return {
      title: 'Uncollected test',
      message:
        `${suite.prefix.slice(0, -1)} only runs *${suite.suffix}, so this file would never run. ` +
        `Rename it to end in ${suite.suffix}: see ${suite.readme}.`,
    };
  }

  return null;
}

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
    const failure = uncollectedTest(file);
    if (failure) {
      failures.push({ file, ...failure });
    }
  }

  if (failures.length === 0) {
    console.log(`No uncollected test added in ${base}...${head}.`);
    return;
  }

  for (const { file, title, message } of failures) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(
        `::error file=${escapeProperty(file)},title=${escapeProperty(title)}::${escapeData(
          message
        )}`
      );
    } else {
      console.error(`${file}: ${message}`);
    }
  }
  console.error(`${failures.length} file(s) would never run.`);
  process.exit(1);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main();
}
