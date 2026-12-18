const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function getNodeMajor(): number {
  return Number(process.version.slice(1).split('.')[0]);
}

function resolveNodeBinary(nodeDir: string): string {
  const binName = process.platform === 'win32' ? 'node.exe' : 'node';
  const nodeBin = path.join(nodeDir, binName);
  if (!fs.existsSync(nodeBin)) {
    throw new Error(`Node binary not found at ${nodeBin} (from v4-node-dir "${nodeDir}")`);
  }
  return nodeBin;
}

function getNodeMajorForBinary(nodeBin: string): number {
  const version = execFileSync(nodeBin, ['-p', 'process.versions.node'], {
    encoding: 'utf8',
  }).trim();
  return Number(version.split('.')[0]);
}

/**
 * @param requiredMajor
 * @param flagName e.g. initial-node
 */
function assertNodeMajor(requiredMajor: number | undefined, flagName: string): void {
  if (requiredMajor == null || !Number.isFinite(requiredMajor)) {
    return;
  }
  const cur = getNodeMajor();
  if (cur !== requiredMajor) {
    console.error(
      `\n❌ Node major mismatch: running ${process.version} (major ${cur}), ` +
        `but --${flagName} requires major ${requiredMajor}. ` +
        `Switch Node and re-run (e.g. nvm use ${requiredMajor}).\n`
    );
    process.exit(1);
  }
}

function assertNodeMajorForBinary(
  nodeBin: string,
  requiredMajor: number | undefined,
  flagName: string
): void {
  if (requiredMajor == null || !Number.isFinite(requiredMajor)) {
    return;
  }
  const cur = getNodeMajorForBinary(nodeBin);
  if (cur !== requiredMajor) {
    console.error(
      `\n❌ Node major mismatch for ${nodeBin}: major ${cur}, ` +
        `but --${flagName} requires major ${requiredMajor}.\n`
    );
    process.exit(1);
  }
}

module.exports = {
  getNodeMajor,
  resolveNodeBinary,
  getNodeMajorForBinary,
  assertNodeMajor,
  assertNodeMajorForBinary,
};
