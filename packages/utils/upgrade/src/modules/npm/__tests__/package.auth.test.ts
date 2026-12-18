import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Package as PackageClass } from '../package';
import { Logger } from '../../logger';

const PROXY_VARIABLES = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
];

// package.ts builds its proxy agent from the environment when it loads, and undici reads NO_PROXY
// on each request, so run each test with a known environment instead of the one of the machine
// that runs the tests (e.g. behind a corporate proxy). The suite restores it after each test.
const loadPackage = (env: Record<string, string> = {}): typeof PackageClass => {
  PROXY_VARIABLES.forEach((name) => delete process.env[name]);
  Object.assign(process.env, env);

  let Package!: typeof PackageClass;
  jest.isolateModules(() => {
    ({ Package } = jest.requireActual<typeof import('../package')>('../package'));
  });

  return Package;
};

// Reproduction for https://github.com/strapi/strapi/issues/26962
// The upgrade tool must send the npm-configured credentials when the registry
// requires authentication, otherwise the registry returns 403 and the upgrade
// fails with "Request failed for <url>".

const TOKEN = 's3cr3t-repro-token';

const mockNpmPackage = {
  _id: '@test/test',
  name: '@test/test',
  versions: {
    '1.0.0': { name: '@test/test', version: '1.0.0' },
  },
};

const mockLogger = {
  debug: jest.fn(),
  warn: jest.fn(),
  isSilent: false,
  isDebug: false,
  setSilent: jest.fn(),
  setDebug: jest.fn(),
  warnings: 0,
  errors: 0,
  stdout: undefined,
  stderr: undefined,
  info: jest.fn(),
  error: jest.fn(),
  raw: jest.fn(),
} as unknown as Logger;

describe('Package.refresh() against an authenticated registry (#26962)', () => {
  let server: http.Server;
  let registryUrl: string;
  let cwd: string;
  const originalEnv = { ...process.env };

  beforeAll((done) => {
    // A registry that mirrors Verdaccio's `access: $authenticated`: reads require auth.
    server = http.createServer((req, res) => {
      if (req.headers.authorization === `Bearer ${TOKEN}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(mockNpmPackage));
      } else {
        res.writeHead(403);
        res.end('Forbidden');
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      registryUrl = `http://127.0.0.1:${port}`;

      // A project whose .npmrc holds a valid token for that registry, exactly
      // like a user who has authenticated with `npm login`.
      cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-auth-'));
      fs.writeFileSync(
        path.join(cwd, '.npmrc'),
        `//127.0.0.1:${port}/:_authToken=${TOKEN}\nregistry=${registryUrl}\n`
      );

      done();
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll((done) => {
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
    server.close(done);
  });

  it('resolves the package version using the configured npm credentials', async () => {
    process.env.NPM_REGISTRY_URL = registryUrl;

    const Package = loadPackage();
    const pkg = new Package('@test/test', cwd, mockLogger);

    // Sanity check: the token itself is valid — an authenticated request works.
    const authed = await fetch(`${registryUrl}/@test/test`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(authed.status).toBe(200);

    // The upgrade tool should succeed too, because credentials are configured.
    await expect(pkg.refresh()).resolves.toBeDefined();
    expect(pkg.isLoaded).toBe(true);
  });

  it('does not send the request through the proxy for a host in NO_PROXY', async () => {
    process.env.NPM_REGISTRY_URL = registryUrl;

    // Nothing listens on port 9, so a request that goes through the proxy fails
    const Package = loadPackage({ HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1' });

    await expect(new Package('@test/test', cwd, mockLogger).refresh()).resolves.toBeDefined();
  });

  it('sends the request through the proxy for a host not in NO_PROXY', async () => {
    process.env.NPM_REGISTRY_URL = registryUrl;

    const Package = loadPackage({ HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: 'example.com' });

    await expect(new Package('@test/test', cwd, mockLogger).refresh()).rejects.toThrow();
  });

  it('sends an https request through HTTP_PROXY when HTTPS_PROXY is not set', async () => {
    // A proxy that records the CONNECT tunnels it is asked to open, then drops them
    const tunnels: string[] = [];
    const proxy = http.createServer();
    proxy.on('connect', (req: http.IncomingMessage, socket: import('node:stream').Duplex) => {
      tunnels.push(req.url ?? '');
      socket.destroy();
    });
    await new Promise<void>((resolve) => {
      proxy.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = proxy.address() as AddressInfo;
      process.env.NPM_REGISTRY_URL = 'https://registry.example.test';

      const Package = loadPackage({ HTTP_PROXY: `http://127.0.0.1:${port}` });

      await expect(new Package('@test/test', cwd, mockLogger).refresh()).rejects.toThrow();
      expect(tunnels).toContain('registry.example.test:443');
    } finally {
      await new Promise((resolve) => {
        proxy.close(resolve);
      });
    }
  });
});
