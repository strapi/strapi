import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { uncollectedTest } from './check-legacy-test-paths.mjs';

describe('uncollectedTest', () => {
  it('rejects any file recreated under tests/', () => {
    assert.ok(uncollectedTest('tests/api/core/strapi/foo.test.api.ts'));
    assert.ok(uncollectedTest('tests/e2e/tests/admin/home.spec.ts'));
    assert.ok(uncollectedTest('tests/cli/commands/strapi.test.ts'));
    assert.ok(uncollectedTest('tests/migration/validate.js'));
    assert.ok(uncollectedTest('tests/helpers/create-context.js'));
    assert.match(uncollectedTest('tests/api/foo.test.api.ts').message, /tests-next\/api/);
    assert.match(uncollectedTest('tests/notes.md').message, /tests\/ was removed/);
  });

  it('rejects a tests-next api, ui or cli file a runner would not collect', () => {
    assert.match(
      uncollectedTest('tests-next/api/tests/core/foo.test.ts').message,
      /\.api-test\.ts/
    );
    assert.ok(uncollectedTest('tests-next/api/tests/core/foo.spec.ts'));
    assert.ok(uncollectedTest('tests-next/api/tests/core/foo.test.api.ts'));
    assert.ok(uncollectedTest('tests-next/api/tests/core/foo.spec.api.js'));
    assert.ok(uncollectedTest('tests-next/api/tests/core/foo.api-test.js'));
    assert.ok(uncollectedTest('tests-next/ui/tests/admin/home.spec.ts'));
    assert.ok(uncollectedTest('tests-next/ui/tests/admin/home.api-test.ts'));
    assert.ok(uncollectedTest('tests-next/cli/tests/strapi/create.test.ts'));
    assert.match(
      uncollectedTest('tests-next/cli/tests/strapi/create.test.ts').message,
      /\.cli-test\.ts/
    );
  });

  it('allows the names each runner collects, and tests outside those suites', () => {
    assert.equal(uncollectedTest('tests-next/api/tests/core/strapi/api/basic.api-test.ts'), null);
    assert.equal(uncollectedTest('tests-next/ui/tests/admin/home.ui-test.ts'), null);
    assert.equal(uncollectedTest('tests-next/cli/tests/strapi/create.cli-test.ts'), null);
    assert.equal(
      uncollectedTest('tests-next/api/tests/core/content-releases/server/extensions.js'),
      null
    );
    assert.equal(uncollectedTest('tests-next/shared/src/app/__tests__/clone.test.ts'), null);
    assert.equal(uncollectedTest('tests-next/migration/fixture/__tests__/registry.test.ts'), null);
    assert.equal(
      uncollectedTest('packages/core/core/src/services/__tests__/reloader.vitest.test.ts'),
      null
    );
  });
});
