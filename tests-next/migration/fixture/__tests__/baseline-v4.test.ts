const path = require('path');

jest.mock('execa', () => jest.fn().mockResolvedValue({}));
jest.mock('../../framework/shared', () => ({
  writeAppDotenv: jest.fn(),
  prepareDockerDatabase: jest.fn(),
  nestedYarnInstallEnv: jest.fn((dbEnv: Record<string, string>) => ({
    PATH: '/usr/bin',
    ...dbEnv,
  })),
}));

const execa = require('execa');
const fs = require('fs');
const { runV4Baseline, prependPath, resolveRepoYarnPath } = require('../../framework/baseline-v4');

const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('baseline-v4', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('prependPath preserves existing Windows Path key casing', () => {
    const out = prependPath({ Path: 'C:\\Windows', FOO: '1' }, 'C:\\node20');
    expect(out.Path).toBe(`C:\\node20${path.delimiter}C:\\Windows`);
    expect(out.PATH).toBeUndefined();
  });

  it('resolveRepoYarnPath resolves the vendored Yarn release from .yarnrc.yml', () => {
    const yarnPath = resolveRepoYarnPath(REPO_ROOT);
    expect(yarnPath).toBeDefined();
    expect(yarnPath).toMatch(/\.yarn[\\/]releases[\\/]yarn-.*\.cjs$/);
  });

  it('runV4Baseline runs vendored Yarn and seed.ts with v4NodeDir while scaffolding on host Node', async () => {
    const mkdirSpy = jest.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined);
    const writeSpy = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);
    const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p: unknown) => {
      if (String(p).endsWith('data.db')) return false;
      return true;
    });

    const v4NodeDir = path.dirname(process.execPath);
    const ctx = {
      REPO_ROOT,
      COMPLEX_DIR: path.join(REPO_ROOT, 'examples', 'complex'),
      MIGRATION_ROOT: '/tmp/mig',
      V4_APP_DIR: '/tmp/mig/v4-app',
      SQLITE_PATH: '/tmp/mig/v4-app/.tmp/data.db',
      DOCKER_COMPOSE_FILE: '/tmp/docker-compose.yml',
      DOTENV_PATH: '/tmp/.env',
    };

    try {
      await runV4Baseline(ctx, {
        database: 'sqlite',
        multiplier: 1,
        dbEnv: { DATABASE_CLIENT: 'sqlite' },
        initialVersion: '4.26.2',
        v4NodeDir,
      });

      expect(execa).toHaveBeenCalledTimes(3);
      // 1) setup-v4-project.ts runs on host Node
      expect(execa.mock.calls[0][0]).toBe(process.execPath);
      expect(execa.mock.calls[0][1]).toEqual(
        expect.arrayContaining([expect.stringContaining('setup-v4-project.ts')])
      );
      // 2) yarn install runs vendored Yarn directly through v4NodeBin with v4NodeDir prepended to PATH
      expect(execa.mock.calls[1][0]).toBe(process.execPath);
      expect(execa.mock.calls[1][1]).toEqual([expect.stringMatching(/yarn-.*\.cjs$/), 'install']);
      expect(execa.mock.calls[1][2].env.PATH.startsWith(`${v4NodeDir}${path.delimiter}`)).toBe(
        true
      );
      // 3) seed.ts runs through v4NodeBin with v4NodeDir prepended to PATH
      expect(execa.mock.calls[2][0]).toBe(process.execPath);
      expect(execa.mock.calls[2][1]).toEqual(
        expect.arrayContaining([path.join('scripts', 'seed.ts')])
      );
      expect(execa.mock.calls[2][2].env.PATH.startsWith(`${v4NodeDir}${path.delimiter}`)).toBe(
        true
      );
    } finally {
      mkdirSpy.mockRestore();
      writeSpy.mockRestore();
      existsSpy.mockRestore();
    }
  });
});
