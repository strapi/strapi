import execa from 'execa';

import { packageManager } from '@strapi/utils';

import { Package } from '../package';
import { getYarnRegistryAuthHeader } from '../yarn-registry-token';

import type { Logger } from '../../logger';

jest.mock('execa');
jest.mock('@strapi/utils', () => ({ packageManager: { getPreferred: jest.fn() } }));

const REGISTRY = 'https://registry.example.com/npm';

const mockExeca = execa as unknown as jest.Mock;

// Answers `yarn config get <name>` like Yarn does: JSON, and secrets hidden unless asked otherwise
const mockYarnConfig = (config: Record<string, unknown>, version = '4.12.0') => {
  mockExeca.mockImplementation(async (_command: string, args: string[]) => {
    if (args[0] === '--version') {
      return { stdout: version };
    }

    const value = config[args[2]] ?? null;
    if (!args.includes('--json')) {
      return { stdout: String(value) };
    }

    const isHidden = args[2].startsWith('npmAuth') && !args.includes('--no-redacted');
    return { stdout: JSON.stringify(isHidden && value ? '********' : value) };
  });
};

describe('getYarnRegistryAuthHeader', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns undefined when no credentials are configured', async () => {
    mockYarnConfig({ npmRegistryServer: REGISTRY, npmRegistries: {} });

    expect(await getYarnRegistryAuthHeader(REGISTRY)).toBeUndefined();
  });

  it('returns undefined when yarn fails', async () => {
    mockExeca.mockRejectedValue(new Error('yarn not found'));

    expect(await getYarnRegistryAuthHeader(REGISTRY)).toBeUndefined();
  });

  it('uses npmAuthToken for the configured registry', async () => {
    mockYarnConfig({ npmRegistryServer: `${REGISTRY}/`, npmAuthToken: 'abc123' });

    expect(await getYarnRegistryAuthHeader(REGISTRY)).toBe('Bearer abc123');
  });

  it.each(['user:pass', 'dXNlcjpwYXNz'])('uses the npmAuthIdent %s', async (npmAuthIdent) => {
    mockYarnConfig({ npmRegistryServer: REGISTRY, npmAuthIdent });

    expect(await getYarnRegistryAuthHeader(REGISTRY)).toBe('Basic dXNlcjpwYXNz');
  });

  it('does not send the top-level credentials to another registry', async () => {
    mockYarnConfig({ npmRegistryServer: 'https://other.example.com', npmAuthToken: 'abc123' });

    expect(await getYarnRegistryAuthHeader(REGISTRY)).toBeUndefined();
  });

  it.each([REGISTRY, '//registry.example.com/npm'])(
    'prefers the npmRegistries entry %s over the top-level credentials',
    async (key) => {
      mockYarnConfig({
        npmRegistryServer: REGISTRY,
        npmAuthToken: 'top-level',
        npmRegistries: { [key]: { npmAuthToken: 'registry-token', npmAuthIdent: null } },
      });

      expect(await getYarnRegistryAuthHeader(REGISTRY)).toBe('Bearer registry-token');
    }
  );
});

describe('Package.refresh() in a Yarn project', () => {
  const logger = { debug: jest.fn(), warn: jest.fn() } as unknown as Logger;
  const originalEnv = { ...process.env };
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.NPM_REGISTRY_URL;
    jest.mocked(packageManager.getPreferred).mockResolvedValue('yarn');
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ _id: '@test/test', name: '@test/test', versions: {} }),
    } as Response);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    process.env = { ...originalEnv };
  });

  it('sends the Yarn Berry credentials', async () => {
    mockYarnConfig({ npmRegistryServer: REGISTRY, npmAuthToken: 'abc123' });

    await new Package('@test/test', __dirname, logger).refresh();

    expect(fetchSpy).toHaveBeenCalledWith(
      `${REGISTRY}/@test/test`,
      expect.objectContaining({ headers: { authorization: 'Bearer abc123' } })
    );
  });

  it('does not read the Yarn Berry settings with Yarn Classic', async () => {
    mockYarnConfig(
      { registry: REGISTRY, npmRegistryServer: REGISTRY, npmAuthToken: 'a' },
      '1.22.22'
    );

    await new Package('@test/test', __dirname, logger).refresh();

    expect(fetchSpy.mock.calls[0][1]).not.toHaveProperty('headers');
  });
});
