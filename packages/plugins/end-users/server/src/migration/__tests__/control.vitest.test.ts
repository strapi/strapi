import { describe, expect, it, vi } from 'vitest';

import { countEndUsersRows, decideMigration, registerMigrationControl } from '../control';
import type { MigrationState } from '../control';
import type { MigrationRecord } from '../record';

const record = (patch: Partial<MigrationRecord> = {}): MigrationRecord => ({
  status: 'completed',
  cutoverAt: '2026-11-01T00:00:00.000Z',
  attempt: 1,
  startedAt: '2026-11-01T00:00:00.000Z',
  completedAt: null,
  rolledBackAt: null,
  cleanedUpAt: null,
  completedSteps: [],
  staged: {},
  carried: { defaultRoleDocumentId: null, copied: [], columns: [] },
  rollbackStartedAt: null,
  claim: null,
  ...patch,
});

const state = (patch: Partial<Omit<MigrationState, 'config'>> & { config?: object } = {}) => {
  const { config, ...rest } = patch;

  return {
    config: {
      fromUsersPermissions: null,
      duplicates: 'keep-oldest',
      registrationFields: null,
      rollback: false,
      cleanup: false,
      ...config,
    },
    compat: true,
    upLoaded: false,
    record: null,
    upUsersTable: false,
    euUsersRows: null,
    euRows: null,
    legacyUserColumns: false,
    ...rest,
  } as MigrationState;
};

const refusal = (decision: ReturnType<typeof decideMigration>) =>
  decision.kind === 'refuse' ? decision.message : '';

describe('decideMigration', () => {
  it('checks when check mode is on and users-permissions is loaded', () => {
    expect(
      decideMigration(state({ config: { fromUsersPermissions: 'check' }, upLoaded: true }))
    ).toEqual({ kind: 'check' });
  });

  it('refuses check mode when eu_users holds users or a migration is recorded, and goes on when it is empty or missing', () => {
    const check = { config: { fromUsersPermissions: 'check' }, upLoaded: true };

    expect(refusal(decideMigration(state({ ...check, euUsersRows: 2, euRows: 2 })))).toContain(
      'eu_users'
    );
    expect(refusal(decideMigration(state({ ...check, record: record() })))).toContain('eu_users');
    expect(decideMigration(state({ ...check, euUsersRows: 0, euRows: 0 }))).toEqual({
      kind: 'check',
    });
    expect(decideMigration(state({ ...check, euUsersRows: null, euRows: null }))).toEqual({
      kind: 'check',
    });
  });

  it('refuses check mode when roles or permissions hold rows while eu_users is empty', () => {
    const check = { config: { fromUsersPermissions: 'check' }, upLoaded: true };

    expect(refusal(decideMigration(state({ ...check, euUsersRows: 0, euRows: 4 })))).toContain(
      'eu_roles'
    );
  });

  it('allows check mode again after a completed rollback, when eu_users is gone', () => {
    const check = {
      config: { fromUsersPermissions: 'check' },
      upLoaded: true,
      record: record({ status: 'rolled-back' }),
    };

    expect(decideMigration(state({ ...check, euUsersRows: null, euRows: null }))).toEqual({
      kind: 'check',
    });
    expect(refusal(decideMigration(state({ ...check, euUsersRows: 3, euRows: 3 })))).toContain(
      'eu_users'
    );
  });

  it('refuses check mode for a migration that stopped part-way', () => {
    expect(
      refusal(
        decideMigration(
          state({
            config: { fromUsersPermissions: 'check' },
            upLoaded: true,
            record: record({ status: 'in-progress' }),
          })
        )
      )
    ).toContain('eu_users');
  });

  it('refuses check mode when users-permissions is not loaded', () => {
    const decision = decideMigration(state({ config: { fromUsersPermissions: 'check' } }));

    expect(decision.kind).toBe('refuse');
    expect(refusal(decision)).toContain('check');
  });

  it('does nothing while users-permissions is loaded', () => {
    expect(
      decideMigration(
        state({ upLoaded: true, upUsersTable: true, config: { fromUsersPermissions: true } })
      )
    ).toEqual({ kind: 'none' });
  });

  it('rolls back a completed migration when asked, with the compatibility mode on', () => {
    expect(decideMigration(state({ config: { rollback: true }, record: record() }))).toEqual({
      kind: 'rollback',
    });
  });

  it('rolls back a migration that stopped part-way, from whatever it reached', () => {
    expect(
      decideMigration(
        state({ config: { rollback: true }, record: record({ status: 'in-progress' }) })
      )
    ).toEqual({ kind: 'rollback' });
  });

  it('says what blocks a rollback of an unfinished migration when the compatibility mode is off', () => {
    const message = refusal(
      decideMigration(
        state({
          config: { rollback: true },
          compat: false,
          record: record({ status: 'in-progress' }),
        })
      )
    );

    expect(message).toContain('compat.usersPermissions');
    expect(message).not.toContain('cleaned up');
  });

  it('finishes an interrupted rollback when asked, even with the compatibility mode off', () => {
    expect(
      decideMigration(
        state({
          config: { rollback: true },
          compat: false,
          record: record({ rollbackStartedAt: '2026-11-02T00:00:00.000Z' }),
        })
      )
    ).toEqual({ kind: 'rollback' });
  });

  it.each(['completed', 'in-progress'] as const)(
    'refuses a start after an interrupted rollback of a %s migration unless migration.rollback is set',
    (status) => {
      const decision = decideMigration(
        state({ record: record({ status, rollbackStartedAt: '2026-11-02T00:00:00.000Z' }) })
      );

      expect(refusal(decision)).toContain(
        'a rollback was interrupted; set migration.rollback: true to finish it'
      );
    }
  );

  it('refuses a rollback while migration.rollback is still set after one', () => {
    const decision = decideMigration(
      state({ config: { rollback: true }, record: record({ status: 'rolled-back' }) })
    );

    expect(refusal(decision)).toContain('migration.rollback');
  });

  it('refuses a rollback when there is no record', () => {
    expect(refusal(decideMigration(state({ config: { rollback: true } })))).toContain(
      'nothing to roll back'
    );
  });

  it('refuses a rollback with the compatibility mode off', () => {
    expect(
      refusal(
        decideMigration(state({ config: { rollback: true }, compat: false, record: record() }))
      )
    ).toContain('compat.usersPermissions');
  });

  it('refuses a rollback after the old tables were cleaned up', () => {
    expect(
      refusal(
        decideMigration(
          state({ config: { rollback: true }, record: record({ cleanedUpAt: '2026-11-02' }) })
        )
      )
    ).toContain('migration.cleanup');
  });

  it('migrates attempt two after a rollback when asked again', () => {
    expect(
      decideMigration(
        state({
          record: record({ status: 'rolled-back', attempt: 1 }),
          upUsersTable: true,
          config: { fromUsersPermissions: true },
        })
      )
    ).toEqual({ kind: 'migrate', attempt: 2 });
  });

  it('refuses after a rollback when the migration is not asked for again', () => {
    expect(
      decideMigration(
        state({
          record: record({ status: 'rolled-back' }),
          upUsersTable: true,
          config: { fromUsersPermissions: false },
        })
      ).kind
    ).toBe('refuse');
  });

  it('refuses after a rollback when the old tables are gone', () => {
    expect(
      decideMigration(
        state({ record: record({ status: 'rolled-back' }), config: { fromUsersPermissions: true } })
      ).kind
    ).toBe('refuse');
  });

  it('cleans up a completed migration only when migration.cleanup is set and the compatibility mode is off', () => {
    expect(
      decideMigration(state({ compat: false, config: { cleanup: true }, record: record() }))
    ).toEqual({ kind: 'cleanup' });
  });

  it('keeps the old data of a completed migration with the compatibility mode off and no migration.cleanup, and says so', () => {
    expect(decideMigration(state({ compat: false, record: record() }))).toEqual({
      kind: 'none',
      note: 'kept',
    });
  });

  it('does not clean up with the compatibility mode on, even when migration.cleanup is set, and says why', () => {
    expect(
      decideMigration(state({ compat: true, config: { cleanup: true }, record: record() }))
    ).toEqual({ kind: 'none', note: 'compat-needs-data' });
  });

  it('does nothing once a completed migration was cleaned up', () => {
    expect(
      decideMigration(
        state({
          compat: false,
          config: { cleanup: true },
          record: record({ cleanedUpAt: '2026-11-02' }),
        })
      )
    ).toEqual({ kind: 'none' });
  });

  it('does nothing for a completed migration with the compatibility mode on', () => {
    expect(decideMigration(state({ record: record() }))).toEqual({ kind: 'none' });
  });

  it('resumes an in-progress migration on the same attempt', () => {
    expect(
      decideMigration(state({ record: record({ status: 'in-progress', attempt: 3 }) }))
    ).toEqual({ kind: 'migrate', attempt: 3 });
  });

  it.each([2, 0])('refuses when eu_users already exists next to up_users, with %i rows', (rows) => {
    const decision = decideMigration(
      state({ upUsersTable: true, euUsersRows: rows, config: { fromUsersPermissions: true } })
    );

    expect(refusal(decision)).toContain('eu_users');
  });

  it('migrates attempt one when asked and eu_users is absent', () => {
    expect(
      decideMigration(state({ upUsersTable: true, config: { fromUsersPermissions: true } }))
    ).toEqual({ kind: 'migrate', attempt: 1 });
  });

  it('refuses when users-permissions tables exist and the migration was not asked for', () => {
    expect(refusal(decideMigration(state({ upUsersTable: true })))).toContain(
      'migration.fromUsersPermissions'
    );
  });

  it('does nothing when the migration is switched off', () => {
    expect(
      decideMigration(state({ upUsersTable: true, config: { fromUsersPermissions: false } }))
    ).toEqual({ kind: 'none' });
  });

  describe('the legacy user columns', () => {
    // compat is off and the columns exist unless a row says otherwise
    const base = { compat: false, legacyUserColumns: true };

    it.each([
      // status, config, expected decision (a refusal is shown as 'refuse')
      ['completed', { fromUsersPermissions: null }, 'refuse'],
      ['completed', { fromUsersPermissions: false }, 'refuse'],
      ['completed', { fromUsersPermissions: true }, 'none'],
      ['completed', { fromUsersPermissions: null, cleanup: true }, 'cleanup'],
      ['completed', { fromUsersPermissions: true, cleanup: true }, 'cleanup'],
      ['in-progress', { fromUsersPermissions: null }, 'refuse'],
      ['in-progress', { fromUsersPermissions: null, cleanup: true }, 'refuse'],
      ['in-progress', { fromUsersPermissions: true, cleanup: true }, 'refuse'],
      ['in-progress', { fromUsersPermissions: true }, 'migrate'],
    ] as const)('%s with %j: %s', (status, config, expected) => {
      expect(decideMigration(state({ ...base, config, record: record({ status }) })).kind).toBe(
        expected
      );
    });

    it('names both ways out for a completed migration, and only the setting for one in progress', () => {
      const completed = refusal(
        decideMigration(state({ ...base, record: record({ status: 'completed' }) }))
      );
      const inProgress = refusal(
        decideMigration(state({ ...base, record: record({ status: 'in-progress' }) }))
      );

      expect(completed).toContain('migration.fromUsersPermissions: true');
      expect(completed).toContain('migration.cleanup: true');
      expect(inProgress).toContain('migration.fromUsersPermissions: true');
      expect(inProgress).not.toContain('migration.cleanup: true');
    });

    it('tells a migration in progress to drop migration.cleanup when that is what undeclares the columns', () => {
      const message = refusal(
        decideMigration(
          state({
            ...base,
            config: { fromUsersPermissions: true, cleanup: true },
            record: record({ status: 'in-progress' }),
          })
        )
      );

      expect(message).toContain('Remove migration.cleanup');
    });

    it('never refuses for the columns with compat on, once cleaned up, after a rollback, or when none is left', () => {
      const config = { fromUsersPermissions: null };

      for (const status of ['completed', 'in-progress'] as const) {
        expect(
          decideMigration(state({ ...base, compat: true, config, record: record({ status }) })).kind
        ).not.toBe('refuse');
        expect(
          decideMigration(
            state({ ...base, legacyUserColumns: false, config, record: record({ status }) })
          ).kind
        ).not.toBe('refuse');
      }

      expect(
        decideMigration(state({ ...base, config, record: record({ cleanedUpAt: '2026-11-02' }) }))
      ).toEqual({ kind: 'none' });
      expect(
        refusal(
          decideMigration(state({ ...base, config, record: record({ status: 'rolled-back' }) }))
        )
      ).not.toContain('columns');
    });
  });

  it('does nothing when there is nothing to migrate', () => {
    expect(decideMigration(state())).toEqual({ kind: 'none' });
  });
});

const countingStrapi = (counts: Record<string, number>) =>
  ({
    db: {
      dialect: {
        schemaInspector: {
          getTables: async () => ['strapi_core_store_settings', ...Object.keys(counts)],
        },
      },
      connection: (table: string) => ({
        count: () => ({ first: async () => ({ count: counts[table] }) }),
      }),
    },
  }) as never;

describe('countEndUsersRows', () => {
  it('is null when no end-users table exists', async () => {
    expect(await countEndUsersRows(countingStrapi({}))).toBeNull();
  });

  it('counts every eu_ table, so roles and permissions count with no users', async () => {
    expect(
      await countEndUsersRows(
        countingStrapi({ eu_users: 0, eu_roles: 2, eu_permissions: 5, eu_sessions: 0 })
      )
    ).toBe(7);
  });
});

const claim = vi.hoisted(() => ({
  held: true,
  calls: [] as string[],
  cleanup: true,
  columns: false,
}));

vi.mock('../record', () => ({
  claimMigration: vi.fn(async () => {
    claim.calls.push('claim');

    return claim.held;
  }),
  releaseMigration: vi.fn(async () => {
    claim.calls.push('release');
  }),
  readRecord: vi.fn(async () => ({
    status: 'completed',
    attempt: 1,
    cleanedUpAt: null,
    rollbackStartedAt: null,
  })),
}));

vi.mock('../config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config')>()),
  readMigrationConfig: () => ({
    fromUsersPermissions: false,
    duplicates: 'keep-oldest',
    registrationFields: null,
    rollback: false,
    cleanup: claim.cleanup,
  }),
}));

vi.mock('../../compat/config', () => ({
  readCompatConfig: () => ({ usersPermissions: false }),
}));

describe('start control cleanup', () => {
  const register = (cleanup: () => Promise<void>, warn = vi.fn()) => {
    let handler: (() => Promise<void>) | undefined;
    const strapi = {
      hook: () => ({
        register(fn: () => Promise<void>) {
          handler = fn;
        },
      }),
      log: { warn, info: vi.fn() },
      plugin: () => undefined,
      db: {
        transaction: async (fn: (ctx: { trx: unknown }) => Promise<void>) => fn({ trx: {} }),
        getSchemaConnection: () => ({
          hasTable: async () => true,
          hasColumn: async (_table: string, column: string) =>
            claim.columns && column === 'password',
        }),
        dialect: { schemaInspector: { getTables: async () => ['eu_users'] } },
        connection: () => ({ count: () => ({ first: async () => ({ count: 0 }) }) }),
      },
    } as never;

    registerMigrationControl(strapi, { cleanup });

    return handler as () => Promise<void>;
  };

  it('takes the claim, runs the cleanup inside it and releases it', async () => {
    claim.calls.length = 0;
    claim.held = true;
    claim.cleanup = true;
    const cleanup = vi.fn(async () => {
      claim.calls.push('cleanup');
    });

    await register(cleanup)();

    expect(claim.calls).toEqual(['claim', 'cleanup', 'release']);
  });

  it('releases the claim when the cleanup fails', async () => {
    claim.cleanup = true;
    claim.calls.length = 0;
    claim.held = true;
    const cleanup = vi.fn().mockRejectedValue(new Error('boom'));

    await expect(register(cleanup)()).rejects.toThrow('boom');
    expect(claim.calls).toEqual(['claim', 'release']);
  });

  it('stops without cleaning up when another start holds the claim', async () => {
    claim.cleanup = true;
    claim.calls.length = 0;
    claim.held = false;
    const cleanup = vi.fn();

    await expect(register(cleanup)()).rejects.toThrow('Another start holds the migration');
    expect(cleanup).not.toHaveBeenCalled();
    expect(claim.calls).toEqual(['claim']);
  });
  it('leaves the old data alone without migration.cleanup, and logs once that it is still there', async () => {
    claim.calls.length = 0;
    claim.held = true;
    claim.cleanup = false;
    const cleanup = vi.fn();
    const warn = vi.fn();

    await register(cleanup, warn)();

    expect(cleanup).not.toHaveBeenCalled();
    expect(claim.calls).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('password hashes');
    expect(warn.mock.calls[0][0]).toContain('migration.cleanup');
  });

  it('stops before the schema sync when the old columns exist and the config no longer declares them', async () => {
    claim.calls.length = 0;
    claim.held = true;
    claim.cleanup = false;
    claim.columns = true;

    const cleanup = vi.fn();

    try {
      await expect(register(cleanup)()).rejects.toThrow(/would drop them/);
      expect(cleanup).not.toHaveBeenCalled();
      expect(claim.calls).toEqual([]);
    } finally {
      claim.columns = false;
    }
  });
});
