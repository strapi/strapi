import { cleanupDistDirectory } from '../../../node/core/clean-dist';
import { action } from '../ts/generate-types';

const mockResolveOutDir = jest.fn();
const mockCompileStrapi = jest.fn();

jest.mock('@strapi/typescript-utils', () => ({
  resolveOutDir: (...args: unknown[]) => mockResolveOutDir(...args),
  generators: { generate: jest.fn().mockResolvedValue({}) },
}));

jest.mock('@strapi/core', () => ({
  compileStrapi: (...args: unknown[]) => mockCompileStrapi(...args),
  // `config.get` returns undefined: typescript.strictTypes is off
  createStrapi: () => ({
    register: async () => ({ config: { get: () => undefined }, destroy: jest.fn() }),
  }),
}));

// The cleanup itself is tested in node/core/__tests__/clean-dist.test.ts
jest.mock('../../../node/core/clean-dist', () => ({
  cleanupDistDirectory: jest.fn(),
}));

const mockCleanup = jest.mocked(cleanupDistDirectory);

describe('ts:generate-types', () => {
  beforeEach(() => {
    mockResolveOutDir.mockReset();
    mockCleanup.mockReset();
    mockCleanup.mockResolvedValue({ status: 'cleaned' });
    mockCompileStrapi.mockReset();
    mockCompileStrapi.mockResolvedValue({ appDir: process.cwd(), distDir: '/app/dist' });
  });

  test('cleans the dist dir of a TypeScript app before it compiles the app', async () => {
    mockResolveOutDir.mockResolvedValue('/app/dist');

    await action({ silent: true });

    expect(mockResolveOutDir).toHaveBeenCalledWith(process.cwd());
    expect(mockCleanup).toHaveBeenCalledTimes(1);
    expect(mockCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ appDir: process.cwd(), distDir: '/app/dist' })
    );
    expect(mockCompileStrapi).toHaveBeenCalledTimes(1);
    expect(mockCleanup.mock.invocationCallOrder[0]).toBeLessThan(
      mockCompileStrapi.mock.invocationCallOrder[0]
    );
  });

  test('passes no dist dir for a JavaScript app, so nothing is removed', async () => {
    // A JavaScript app has no outDir
    mockResolveOutDir.mockResolvedValue(undefined);

    await action({ silent: true });

    expect(mockResolveOutDir).toHaveBeenCalledWith(process.cwd());
    expect(mockCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ appDir: process.cwd(), distDir: undefined })
    );
    expect(mockCompileStrapi).toHaveBeenCalledTimes(1);
  });

  test('fails without compiling when the cleanup fails', async () => {
    mockResolveOutDir.mockResolvedValue('/app/dist');
    const error = new Error('EACCES');
    mockCleanup.mockResolvedValue({ status: 'failed', error });

    await expect(action({ silent: true })).rejects.toThrow(
      expect.objectContaining({
        message: 'Could not clean the dist dir before compiling',
        cause: error,
      })
    );
    expect(mockCompileStrapi).not.toHaveBeenCalled();
  });

  test('still compiles when the cleanup refuses a dist dir that contains the app', async () => {
    mockResolveOutDir.mockResolvedValue(process.cwd());
    mockCleanup.mockResolvedValue({ status: 'refused' });

    await action({ silent: true });

    expect(mockCompileStrapi).toHaveBeenCalledTimes(1);
  });
});
