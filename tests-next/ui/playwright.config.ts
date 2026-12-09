import os from 'node:os';
import path from 'node:path';

import { defineConfig, devices, type Project, type ReporterDescription } from '@playwright/test';
import { SUITE_PORT_RANGE, editionFromEnv } from '@strapi/tests-shared';

import type { AppOptions } from './fixtures/app';
import { extraPluginsRequired } from './setup/extra-plugins';

const REPORTS_DIR = path.join(__dirname, '../../test-apps/next/reports');

/**
 * Edition contract (tests-next/README.md, Edition), from STRAPI_TEST_EDITION. A CE run runs
 * every test but the `@ee` ones. An EE run replays the `@ee` and `@smoke` tests only: the rest
 * behaves the same in both editions.
 */
const edition = editionFromEnv();

/**
 * Browser projects (RFC D10). Chromium always; WebKit in CI, or locally with TESTS_WEBKIT=true.
 * Each project sets its server mode, so a `prod` project only adds an entry here.
 */
const withWebkit = !!process.env.CI || process.env.TESTS_WEBKIT === 'true';

const projects: Project<AppOptions>[] = [
  {
    name: 'chromium',
    use: { ...devices['Desktop Chrome'], serverMode: 'develop' },
  },
  ...(withWebkit
    ? [
        {
          name: 'webkit',
          // Desktop Safari renders at a device scale factor of 2. CI has no GPU, so WebKit draws
          // four times the pixels on the CPU: 1 makes the tests about a quarter faster there.
          use: {
            ...devices['Desktop Safari'],
            deviceScaleFactor: 1,
            serverMode: 'develop' as const,
          },
        },
      ]
    : []),
];

/**
 * The Piwi dashboard reporter, which tracks flaky tests, when PIWI_DASHBOARD_URL is set (CI
 * passes it with PIWI_API_KEY and PIWI_RUN_LABEL), like the legacy suite
 * (playwright.base.config.js). Without it, the suite never loads the reporter.
 */
const piwiReporter: ReporterDescription[] = process.env.PIWI_DASHBOARD_URL
  ? [
      [
        '@piwitests/reporter',
        {
          serverUrl: process.env.PIWI_DASHBOARD_URL,
          projectName: process.env.PIWI_PROJECT_NAME || 'strapi',
          // Past this budget the reporter keeps the results locally and the run goes on, so a
          // slow dashboard doesn't hold the job (its default is 15 minutes).
          submitTimeout: Number(process.env.PIWI_SUBMIT_TIMEOUT) || 60_000,
        },
      ],
    ]
  : [];

/**
 * In the Enterprise plugins CI job (TESTS_REQUIRE_ENTERPRISE_PLUGINS=true), a run where no test of
 * that domain ran fails instead of going green.
 */
const enterprisePluginsReporter: ReporterDescription[] = extraPluginsRequired()
  ? [['./setup/enterprise-plugins-reporter.ts']]
  : [];

/**
 * Also the config of `npx playwright test`, UI mode (`--ui`) and the VS Code extension: run them
 * from tests-next/ui (see its README).
 */
export default defineConfig<AppOptions>({
  testDir: './tests',
  testMatch: '**/*.ui-test.ts',
  forbidOnly: !!process.env.CI,
  ...(edition === 'ee' ? { grep: /@ee|@smoke/ } : { grepInvert: /@ee/ }),
  // In CI, JUnit and HTML reports next to the generated apps, uploaded as artifacts.
  reporter: process.env.CI
    ? [
        ['line'],
        ['junit', { outputFile: path.join(REPORTS_DIR, 'junit', 'ui.xml') }],
        ['html', { open: 'never', outputFolder: path.join(REPORTS_DIR, 'ui-html') }],
        ...piwiReporter,
        ...enterprisePluginsReporter,
      ]
    : [['list'], ...piwiReporter, ...enterprisePluginsReporter],
  // CI keeps no browser to replay a failure in: a trace of each failed test lands in the HTML
  // report, which the workflow uploads. PLAYWRIGHT_TRACE_SNAPSHOTS=false leaves the DOM and
  // network snapshots out of it, as in the legacy suite: the Enterprise plugins job sets it, so its
  // traces hold no network response.
  use: {
    trace: {
      mode: 'retain-on-failure',
      snapshots: process.env.PLAYWRIGHT_TRACE_SNAPSHOTS !== 'false',
    },
  },
  globalSetup: './setup/global-setup.ts',
  // One app and DB per worker (fixtures/app.ts). Files run in parallel, the tests of a file in
  // order in one worker (the `file` reset scope needs it), and `--shard` splits by file.
  fullyParallel: false,
  // Playwright's default (half the CPU cores), capped to the ui port range: one port per worker.
  workers: Math.min(Math.max(1, Math.floor(os.cpus().length / 2)), SUITE_PORT_RANGE),
  projects,
});
