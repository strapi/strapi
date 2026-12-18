const path = require('path');
const {
  getNodeMajor,
  resolveNodeBinary,
  getNodeMajorForBinary,
  assertNodeMajorForBinary,
} = require('../../framework/node-check');

describe('node-check', () => {
  it('resolves the node binary from a valid directory', () => {
    const dir = path.dirname(process.execPath);
    const bin = resolveNodeBinary(dir);
    expect(bin).toBe(process.execPath);
  });

  it('throws when the node binary is missing in the given directory', () => {
    expect(() => resolveNodeBinary('/nonexistent-v4-node-dir')).toThrow(/Node binary not found/);
  });

  it('reads the major version from a node binary', () => {
    expect(getNodeMajorForBinary(process.execPath)).toBe(getNodeMajor());
  });

  it('passes assertNodeMajorForBinary when major matches or is undefined', () => {
    expect(() =>
      assertNodeMajorForBinary(process.execPath, getNodeMajor(), 'initial-node')
    ).not.toThrow();
    expect(() =>
      assertNodeMajorForBinary(process.execPath, undefined, 'initial-node')
    ).not.toThrow();
  });
});
