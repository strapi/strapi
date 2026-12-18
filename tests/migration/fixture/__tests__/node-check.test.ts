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

  it('logs and exits with code 1 when assertNodeMajorForBinary sees a mismatch', () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);

    try {
      expect(() =>
        assertNodeMajorForBinary(process.execPath, getNodeMajor() + 1, 'initial-node')
      ).toThrow('process.exit');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('--initial-node requires major')
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      errorSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
