import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // tests-next/shared has unit tests of the test infrastructure (its suites run in their own jobs).
    projects: ['packages/**/vitest*.config.*', 'tests-next/shared/vitest.config.ts'],
    // Enabled via the `--coverage` CLI flag. The lcov.info report is uploaded to SonarQube in CI.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcovonly'],
    },
  },
});
