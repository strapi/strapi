import path from 'node:path';

import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

import { REQUIRE_EXTRA_PLUGINS_ENV_VAR } from './extra-plugins';

const DOMAIN_DIR = path.join(__dirname, '..', 'tests', 'enterprise-plugins') + path.sep;

/**
 * Loaded when TESTS_REQUIRE_ENTERPRISE_PLUGINS=true (the `e2e_enterprise_plugins` CI job): fails
 * the run when no test of the `enterprise-plugins` domain ran, for example when they were all
 * skipped because the license lacks a feature or a filter left them out. Elsewhere the domain
 * skips without the plugins and the run stays green.
 */
export default class EnterprisePluginsReporter implements Reporter {
  private ran = 0;

  onTestEnd(test: TestCase, result: TestResult) {
    if (test.location.file.startsWith(DOMAIN_DIR) && result.status !== 'skipped') {
      this.ran += 1;
    }
  }

  async onEnd(result: FullResult): Promise<{ status?: FullResult['status'] } | undefined> {
    if (this.ran > 0 || result.status === 'interrupted') {
      return undefined;
    }
    console.error(
      `\n${REQUIRE_EXTRA_PLUGINS_ENV_VAR}=true but no test of tests/enterprise-plugins ran: failing the run.\n`
    );
    return { status: 'failed' };
  }
}
