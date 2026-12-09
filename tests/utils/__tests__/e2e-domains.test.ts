import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { EE_ONLY_DOMAINS, selectRunnableDomains } from '../runners/e2e-domains';

const DOMAINS = ['admin', 'content-manager', ...EE_ONLY_DOMAINS];

describe('selectRunnableDomains', () => {
  test('a CE job skips the Enterprise-only domains', () => {
    const { runnable, skipped } = selectRunnableDomains(DOMAINS, { isCE: true });

    expect(runnable).toEqual(['admin', 'content-manager']);
    expect(skipped.map(({ domain }) => domain)).toEqual(EE_ONLY_DOMAINS);
  });

  test('an EE job runs every domain', () => {
    const { runnable } = selectRunnableDomains(DOMAINS, { isCE: false });

    expect(runnable).toEqual(DOMAINS);
  });
});

/**
 * The rule above is only safe while every spec in those domains gates itself the same way. A
 * spec that runs without the gate would be skipped by the runner and never run, so these fail
 * first.
 */
const E2E_TESTS = path.resolve(__dirname, '../../e2e/tests');

const specsOf = (domain: string) =>
  readdirSync(path.join(E2E_TESTS, domain), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.spec.ts'))
    .map((file) => ({ file, source: readFileSync(path.join(E2E_TESTS, domain, file), 'utf8') }));

// A test or describe block at the top level of a spec runs whatever the gate says.
const UNGATED_BLOCK = /^test(\.describe)?(\.(only|serial|parallel))?\(/m;

// Skipped while no domain is listed: Vitest fails a suite that has no test.
describe.skipIf(EE_ONLY_DOMAINS.length === 0)('the gated domains', () => {
  test.each(
    EE_ONLY_DOMAINS.flatMap((domain) => specsOf(domain).map((spec) => ({ domain, ...spec })))
  )('$domain/$file only runs in the Enterprise Edition', ({ source }) => {
    expect(source).toContain("describeOnCondition(edition === 'EE')");
    expect(source).not.toMatch(UNGATED_BLOCK);
  });
});
