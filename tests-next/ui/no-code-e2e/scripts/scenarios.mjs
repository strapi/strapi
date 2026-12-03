// @ts-check
/**
 * Lints the scenarios and says what a generation run would do. No model call, no dependency:
 * the workflow runs it before installing anything, and QA engineers can run it locally.
 *
 *   node tests-next/ui/no-code-e2e/scripts/scenarios.mjs [--check]
 *
 * Exit code 1 when a scenario is invalid. With `--check`, also when the scenarios and the
 * generated specs are out of sync (a spec to generate or to delete): the check every PR runs, so
 * a scenario can't reach develop without its spec. In GitHub Actions, writes the `generate`
 * output (`true` when a spec needs generating or deleting).
 */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { loadConfig, plan } from './lib.mjs';

const { values } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
const work = plan(loadConfig());
let errors = 0;

for (const { file, errors: fileErrors, warnings } of work.lint) {
  if (!fileErrors.length && !warnings.length) continue;
  console.log(file);
  for (const error of fileErrors) console.log(`  ✖ ${error}`);
  for (const warning of warnings) console.log(`  ⚠ ${warning}`);
  errors += fileErrors.length;
}

console.log('');
console.log(
  `To generate : ${work.toGenerate.map((scenario) => scenario.meta.id).join(', ') || '—'}`
);
console.log(`Up to date  : ${work.upToDate.map((scenario) => scenario.meta.id).join(', ') || '—'}`);
console.log(
  `Skipped     : ${work.skipped.map(({ scenario, reason }) => `${scenario.meta.id} (${reason})`).join(', ') || '—'}`
);
console.log(`To delete   : ${work.orphans.join(', ') || '—'}`);

const hasWork = work.toGenerate.length > 0 || work.orphans.length > 0;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `generate=${hasWork}\n`);

if (errors) {
  console.log(`\n${errors} error(s): fix the scenarios above.`);
  process.exit(1);
}

if (values.check && hasWork) {
  console.log(
    [
      '',
      'Scenarios and generated specs are out of sync.',
      'On a PR from this repository, the "No-code E2E: generate" workflow pushes the specs: wait',
      'for it, or fix the scenarios it refused or asked about. A PR from a fork cannot run it: a',
      'maintainer has to push the scenarios from a branch of the repository.',
    ].join('\n')
  );
  process.exit(1);
}
