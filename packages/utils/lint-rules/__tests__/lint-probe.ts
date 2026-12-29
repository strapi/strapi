import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const PLUGIN = './packages/utils/lint-rules/lodash-rules.js';

type Result = { messages: { ruleId: string | null; line: number }[] };

/**
 * Lints source with the `bunfig.toml` of this repo, copied to a temp folder: a probe file never
 * lands in a real source tree, where a concurrent lint would see it.
 */
export const createLintProbe = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-lint-')));
  const config = fs.readFileSync(path.join(repoRoot, 'bunfig.toml'), 'utf8');

  if (!config.includes(PLUGIN)) {
    throw new Error(`bunfig.toml does not load ${PLUGIN}`);
  }

  fs.writeFileSync(
    path.join(root, 'bunfig.toml'),
    config.replace(PLUGIN, path.join(repoRoot, PLUGIN))
  );

  return {
    /** The lines that `ruleId` reports in `source`. */
    lintLines(ruleId: string, source: string) {
      fs.writeFileSync(path.join(root, 'probe.js'), source);

      // Exits 1 when it reports errors, and 2 when it cannot run
      const { status, stdout, stderr } = spawnSync(
        'bun',
        ['lint', '--no-script', '--format', 'json', 'probe.js'],
        { cwd: root, encoding: 'utf8' }
      );

      if (status !== 0 && status !== 1) {
        throw new Error(`bun lint failed: ${stderr}`);
      }

      return (JSON.parse(stdout) as Result[])
        .flatMap(({ messages }) => messages)
        .filter((message) => message.ruleId === ruleId)
        .map(({ line }) => line)
        .sort((a, b) => a - b);
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
};
