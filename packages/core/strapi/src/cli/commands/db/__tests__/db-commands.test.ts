import { action as statusAction } from '../status';
import { action as migrateAction } from '../migrate';
import { action as migrateDownAction } from '../migrate-down';
import { action as pushAction } from '../push';

const register = jest.fn();
const initDatabase = jest.fn();
const syncDatabase = jest.fn();
const load = jest.fn();
const destroy = jest.fn();
const checkStatus = jest.fn();
const migrationsStatus = jest.fn();
const userUp = jest.fn();
const userDown = jest.fn();
const internalUp = jest.fn();
const configGet = jest.fn();

const mockApp = {
  register,
  initDatabase,
  syncDatabase,
  load,
  destroy,
  config: { get: configGet },
  db: {
    config: { settings: { schemaSync: 'check', forceMigration: true } },
    getInfo: jest.fn(() => ({ client: 'sqlite', displayName: '.tmp/data.db' })),
    schema: {
      checkStatus,
    },
    migrations: {
      status: migrationsStatus,
      providers: {
        user: {
          up: userUp,
          down: userDown,
        },
        internal: {
          up: internalUp,
        },
      },
    },
  },
};

jest.mock('@strapi/core', () => ({
  createStrapi: jest.fn(() => mockApp),
  compileStrapi: jest.fn(async () => ({ appDir: '/app', distDir: '/app' })),
}));

describe('db CLI commands', () => {
  let consoleLog: jest.SpyInstance;
  let consoleWarn: jest.SpyInstance;
  const originalExitCode = process.exitCode;

  beforeEach(() => {
    jest.clearAllMocks();
    process.exitCode = undefined;
    mockApp.db.config.settings.forceMigration = true;
    configGet.mockReturnValue('development');
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
    consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleLog.mockRestore();
    consoleWarn.mockRestore();
    process.exitCode = originalExitCode;
  });

  describe('db:status', () => {
    it('reports in-sync status without calling load() or setting non-zero exitCode', async () => {
      checkStatus.mockResolvedValue({
        inSync: true,
        schemaInitialized: true,
        schemaChanged: false,
        storedHash: 'abc',
        currentHash: 'abc',
        pendingMigrations: { user: [], internal: [] },
      });
      migrationsStatus.mockResolvedValue({
        user: { tableExists: true, executed: ['001.js'], pending: [] },
        internal: { tableExists: true, executed: [], pending: [] },
        hasPending: false,
      });

      await statusAction({ json: true });

      expect(register).toHaveBeenCalledTimes(1);
      expect(initDatabase).toHaveBeenCalledTimes(1);
      expect(load).not.toHaveBeenCalled();
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBeUndefined();

      const payload = JSON.parse(consoleLog.mock.calls[0][0]);
      expect(payload.inSync).toBe(true);
      expect(payload.schemaSync).toBe('check');
    });

    it('sets exitCode to 1 and prints diff when out of sync', async () => {
      checkStatus.mockResolvedValue({
        inSync: false,
        schemaInitialized: true,
        schemaChanged: true,
        storedHash: 'old',
        currentHash: 'new',
        pendingMigrations: { user: [{ name: '002.js' }], internal: [] },
        diff: {
          tables: {
            added: [{ name: 'tags' }],
            removed: [],
            updated: [],
            unchanged: [],
          },
        },
      });
      migrationsStatus.mockResolvedValue({
        user: { tableExists: true, executed: ['001.js'], pending: [{ name: '002.js' }] },
        internal: { tableExists: true, executed: [], pending: [] },
        hasPending: true,
      });

      await statusAction({ diff: true });

      expect(checkStatus).toHaveBeenCalledWith({ includeDiff: true });
      expect(process.exitCode).toBe(1);
      const output = consoleLog.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(output).toContain('002.js');
      expect(output).toContain('+ table tags');
      expect(output).toContain('db:migrate');
    });
  });

  describe('db:migrate', () => {
    it('supports --dry-run without running any migrations', async () => {
      migrationsStatus.mockResolvedValue({
        user: { tableExists: true, executed: [], pending: [{ name: '001.js' }] },
        internal: { tableExists: true, executed: [], pending: [{ name: '5.0.0-internal' }] },
        hasPending: true,
      });

      await migrateAction({ dryRun: true });

      expect(userUp).not.toHaveBeenCalled();
      expect(internalUp).not.toHaveBeenCalled();
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('runs pending user migrations before internal migrations', async () => {
      const order: string[] = [];
      migrationsStatus.mockResolvedValue({
        user: { tableExists: true, executed: [], pending: [{ name: '001.js' }] },
        internal: { tableExists: true, executed: [], pending: [{ name: '5.0.0-internal' }] },
        hasPending: true,
      });
      userUp.mockImplementation(async () => {
        order.push('user');
        return [{ name: '001.js' }];
      });
      internalUp.mockImplementation(async () => {
        order.push('internal');
        return [{ name: '5.0.0-internal' }];
      });

      await migrateAction();

      expect(order).toEqual(['user', 'internal']);
      expect(destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('db:migrate:down', () => {
    it('reverts executed user migrations with the requested step', async () => {
      userDown.mockResolvedValue([{ name: '002.js' }, { name: '001.js' }]);

      await migrateDownAction({ step: '2' });

      expect(userDown).toHaveBeenCalledWith({ step: 2 });
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid --step values before booting Strapi', async () => {
      await expect(migrateDownAction({ step: '0' })).rejects.toThrow(/Invalid --step value/);
      expect(register).not.toHaveBeenCalled();
    });
  });

  describe('db:push', () => {
    it('runs syncDatabase with flags and warns in production', async () => {
      configGet.mockReturnValue('production');
      syncDatabase.mockResolvedValue('CHANGED');

      await pushAction({ force: false, skipMigrations: true });

      expect(consoleWarn).toHaveBeenCalled();
      expect(mockApp.db.config.settings.forceMigration).toBe(false);
      expect(syncDatabase).toHaveBeenCalledWith({ skipMigrations: true });
      expect(destroy).toHaveBeenCalledTimes(1);
    });
  });
});
