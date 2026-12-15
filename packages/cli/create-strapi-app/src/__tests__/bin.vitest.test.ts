import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// `bin/index.js` loads `../dist/index.js`. A copy of the bin next to a fake dist checks how the bin
// turns the result of `run` into an exit code, without a build.
describe('bin/index.js', () => {
  let dir: string;

  const runBin = (runBody: string) => {
    fs.writeFileSync(
      path.join(dir, 'dist', 'index.js'),
      `exports.run = async () => { ${runBody} };`
    );

    try {
      execFileSync(process.execPath, [path.join(dir, 'bin', 'index.js')], { stdio: 'ignore' });

      return 0;
    } catch (error) {
      return (error as { status: number }).status;
    }
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csa-bin-'));
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.copyFileSync(path.join(__dirname, '../../bin/index.js'), path.join(dir, 'bin', 'index.js'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('exits with 0 when the run succeeds', () => {
    expect(runBin('')).toBe(0);
  });

  it('keeps an exit code set during the run, such as a failed admin step', () => {
    expect(runBin('process.exitCode = 1;')).toBe(1);
  });

  it('exits with 1 when the run throws', () => {
    expect(runBin("throw new Error('boom');")).toBe(1);
  });
});
