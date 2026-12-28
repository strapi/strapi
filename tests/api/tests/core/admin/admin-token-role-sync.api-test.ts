import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldContentType,
  scaffoldServerScript,
  seed,
  startServer,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  port,
  setupApp,
  type Client,
  type Method,
  type Response,
  type TestApp,
} from '../../helpers';

type PermissionPayload = {
  action: string;
  subject: UID.ContentType | null;
  conditions: string[];
  properties: Record<string, unknown>;
  actionParameters?: Record<string, unknown>;
};

type Rq = (options: {
  url: string;
  method: Method;
  body?: unknown;
}) => Promise<{ status: number; body: Response['body'] }>;

// `{ url, method, body }` in, `{ status, body }` out
const asRq =
  (client: Client): Rq =>
  async ({ url, method, body }) => {
    const res = await client.request(url, { method, body });

    return { status: res.status, body: res.body };
  };

const SCRIPT = 'admin-token-role-sync';

/**
 * Integration tests for admin token permission sync.
 *
 * These tests verify that when role permissions or user-role bindings change,
 * admin token permissions are correctly reconciled (clamped, never expanded).
 *
 * Sync triggers:
 *  - T1: role.assignPermissions → syncPermissionsForRole (fires when permissionsToAdd.length > 0 || permissionsToDelete.length > 0)
 *  - T2: admin::user afterUpdate lifecycle → syncPermissionsForUser (fires when roles field changes)
 *  - T3: admin::role beforeDelete/afterDelete lifecycles → syncPermissionsForUser for each affected user
 */
describe('Admin Token Role Sync (api)', () => {
  let ctx: TestApp;

  const CT_UID: UID.ContentType = 'api::sync-article.sync-article';
  const SYNC_ACTION = 'plugin::content-manager.explorer.read';
  const SYNC_ACTION_2 = 'plugin::content-manager.explorer.create';
  const SYNC_SUBJECT = CT_UID;
  const PASSWORD = 'Password123';

  const ADMIN_TOKEN_PERMS = [
    { action: 'admin::admin-tokens.create', subject: null, conditions: [], properties: {} },
    { action: 'admin::admin-tokens.read', subject: null, conditions: [], properties: {} },
    { action: 'admin::admin-tokens.update', subject: null, conditions: [], properties: {} },
    { action: 'admin::admin-tokens.delete', subject: null, conditions: [], properties: {} },
    { action: 'admin::admin-tokens.regenerate', subject: null, conditions: [], properties: {} },
  ];

  // Shared fixtures created in beforeAll
  let roleA: { id: Data.ID; code: string };
  let roleB: { id: Data.ID; code: string };
  let syncUserId: Data.ID;
  let syncUserBothId: Data.ID;
  let rqSync: Rq;
  let rqSyncBoth: Rq;

  // Per-test tokens (reset in beforeEach)
  let tokenA: { id: Data.ID };
  let tokenBoth: { id: Data.ID };

  const utils = {
    // Without the role controller's i18n hook and permission ceiling
    assignPermissionsToRole: (roleId: Data.ID, permissions: PermissionPayload[]) =>
      runInServer(ctx.server, SCRIPT, 'assignPermissions', { roleId, permissions }),
    createRole: async (role: { name: string; description: string }) =>
      (await seed(ctx.server, { adminRoles: [role] })).adminRoles[0],
    // `roles` are role codes
    createUser: async (user: {
      email: string;
      firstname: string;
      lastname: string;
      roles: string[];
    }) => (await seed(ctx.server, { adminUsers: [{ ...user, password: PASSWORD }] })).adminUsers[0],
    deleteUserById: (id: Data.ID) =>
      queryDb(ctx.server, 'admin::user', 'delete', { where: { id } }),
    getSuperAdminRole: () =>
      queryDb<{ id: Data.ID; code: string }>(ctx.server, 'admin::role', 'findOne', {
        where: { code: 'strapi-super-admin' },
      }),
  };

  const createAuthRequest = async (email: string) =>
    asRq(await createAdminClient(ctx.server, { email, password: PASSWORD }));

  const deleteAllAdminTokens = async () => {
    await queryDb(ctx.server, 'admin::api-token', 'deleteMany', { where: { kind: 'admin' } });
  };

  /**
   * Read permission rows directly from DB for a given token, bypassing the API.
   * Returns only the fields relevant for assertions.
   */
  const getAdminPermissionsFromDB = async (
    tokenId: Data.ID
  ): Promise<Array<{ action: string; conditions: string[] }>> => {
    const perms = await queryDb<Array<{ action: string; conditions: string[] | null }>>(
      ctx.server,
      'admin::permission',
      'findMany',
      { where: { apiToken: { id: tokenId } } }
    );
    return perms.map((p) => ({
      action: p.action,
      conditions: p.conditions ?? [],
    }));
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-token-role-sync',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'sync-article',
          pluralName: 'sync-articles',
          displayName: 'SyncArticle',
          draftAndPublish: false,
          // Localized so that locales are enforced (T1-6); they are ignored on other types
          pluginOptions: { i18n: { localized: true } },
          attributes: {
            title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
            body: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          },
        });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-token-role-sync.js'));
      },
      seed: {
        adminRoles: [
          // roleA: grants SYNC_ACTION + SYNC_ACTION_2 + admin-tokens CRUD
          {
            name: 'sync-test-role-a',
            code: 'sync-test-role-a',
            description: 'Role A for sync tests',
            permissions: [
              { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
              { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
              ...ADMIN_TOKEN_PERMS,
            ],
          },
          // roleB: grants SYNC_ACTION only (intentionally overlaps roleA)
          {
            name: 'sync-test-role-b',
            code: 'sync-test-role-b',
            description: 'Role B for sync tests',
            permissions: [
              { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
            ],
          },
        ],
        adminUsers: [
          // syncUser: single-role user (roleA only)
          {
            email: 'sync-user@test.com',
            firstname: 'Sync',
            lastname: 'User',
            password: PASSWORD,
            roles: ['sync-test-role-a'],
          },
          // syncUserBoth: multi-role user (roleA + roleB)
          {
            email: 'sync-user-both@test.com',
            firstname: 'SyncBoth',
            lastname: 'User',
            password: PASSWORD,
            roles: ['sync-test-role-a', 'sync-test-role-b'],
          },
        ],
      },
    });

    [roleA, roleB] = ctx.seeded.adminRoles;
    [{ id: syncUserId }, { id: syncUserBothId }] = ctx.seeded.adminUsers;

    rqSync = await createAuthRequest('sync-user@test.com');
    rqSyncBoth = await createAuthRequest('sync-user-both@test.com');
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await deleteAllAdminTokens();

    // Restore roleA to its full set of permissions before each test
    await utils.assignPermissionsToRole(roleA.id, [
      { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
      { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
      ...ADMIN_TOKEN_PERMS,
    ]);

    // Restore roleB to its full set of permissions before each test
    await utils.assignPermissionsToRole(roleB.id, [
      { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
    ]);

    // Restore syncUser to roleA only
    await queryDb(ctx.server, 'admin::user', 'update', {
      where: { id: syncUserId },
      data: { roles: [roleA.id] },
    });

    // Restore syncUserBoth to roleA + roleB
    await queryDb(ctx.server, 'admin::user', 'update', {
      where: { id: syncUserBothId },
      data: { roles: [roleA.id, roleB.id] },
    });

    // Create baseline tokens with SYNC_ACTION
    const resA = await rqSync({
      url: '/admin/admin-tokens',
      method: 'POST',
      body: {
        name: 'sync-token-a',
        adminPermissions: [
          { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ],
      },
    });
    expect(resA.status).toBe(201);
    tokenA = resA.body.data;

    const resBoth = await rqSyncBoth({
      url: '/admin/admin-tokens',
      method: 'POST',
      body: {
        name: 'sync-token-both',
        adminPermissions: [
          { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ],
      },
    });
    expect(resBoth.status).toBe(201);
    tokenBoth = resBoth.body.data;
  });

  // ---------------------------------------------------------------------------
  // T1 — Role permissions edited (assignPermissions → syncForRole)
  // ---------------------------------------------------------------------------

  describe('T1 — Role permissions edited', () => {
    test('T1-1 Remove permission → token permission deleted', async () => {
      // Strip SYNC_ACTION from roleA (keep only admin-tokens CRUD so the user can still operate)
      await utils.assignPermissionsToRole(roleA.id, [...ADMIN_TOKEN_PERMS]);

      const perms = await getAdminPermissionsFromDB(tokenA.id);
      const actions = perms.map((p) => p.action);
      expect(actions).not.toContain(SYNC_ACTION);
    });

    test('T1-2 Add permission → existing token unaffected (no expansion)', async () => {
      // beforeEach gave roleA SYNC_ACTION_2: take it away, so that the call below adds it
      await utils.assignPermissionsToRole(roleA.id, [
        { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ...ADMIN_TOKEN_PERMS,
      ]);

      // tokenA was created with SYNC_ACTION only; now add SYNC_ACTION_2 to roleA
      // Sync never expands — token should still have only SYNC_ACTION
      await utils.assignPermissionsToRole(roleA.id, [
        { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ...ADMIN_TOKEN_PERMS,
      ]);

      const perms = await getAdminPermissionsFromDB(tokenA.id);
      const actions = perms.map((p) => p.action);
      expect(actions).toContain(SYNC_ACTION);
      expect(actions).not.toContain(SYNC_ACTION_2);
    });

    test('T1-3 Multi-role: permission shared by two roles; remove from one → token keeps it', async () => {
      // Remove SYNC_ACTION from roleA; roleB still grants it
      // syncUserBoth still has roleB → tokenBoth should keep SYNC_ACTION
      await utils.assignPermissionsToRole(roleA.id, [
        { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ...ADMIN_TOKEN_PERMS,
      ]);

      const perms = await getAdminPermissionsFromDB(tokenBoth.id);
      const actions = perms.map((p) => p.action);
      expect(actions).toContain(SYNC_ACTION);
    });

    test('T1-4 Conditions sync: role gains condition → token condition updated', async () => {
      // Re-assign roleA with SYNC_ACTION + condition
      // This deletes + re-creates permissions, triggering sync for the previous token (empty conditions)
      await utils.assignPermissionsToRole(roleA.id, [
        {
          action: SYNC_ACTION,
          subject: SYNC_SUBJECT,
          conditions: ['admin::is-creator'],
          properties: {},
        },
        ...ADMIN_TOKEN_PERMS,
      ]);

      const permsWithCondition = await getAdminPermissionsFromDB(tokenA.id);
      const syncPerm = permsWithCondition.find((p) => p.action === SYNC_ACTION);
      expect(syncPerm).toBeDefined();
      expect(syncPerm?.conditions).toStrictEqual(['admin::is-creator']);

      // Revert: re-assign with empty conditions
      await utils.assignPermissionsToRole(roleA.id, [
        { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ...ADMIN_TOKEN_PERMS,
      ]);

      const permsReverted = await getAdminPermissionsFromDB(tokenA.id);
      const syncPermReverted = permsReverted.find((p) => p.action === SYNC_ACTION);
      expect(syncPermReverted).toBeDefined();
      expect(syncPermReverted?.conditions).toStrictEqual([]);
    });

    test('T1-5 Pure addition to second role triggers condition re-sync', async () => {
      // roleX: SYNC_ACTION with condition + admin-token CRUD actions
      // roleY: initially empty
      const roleX = await utils.createRole({
        name: 't1-5-role-x',
        description: 'Role X for T1-5',
      });
      const roleY = await utils.createRole({
        name: 't1-5-role-y',
        description: 'Role Y for T1-5',
      });

      try {
        await utils.assignPermissionsToRole(roleX.id, [
          {
            action: SYNC_ACTION,
            subject: SYNC_SUBJECT,
            conditions: ['admin::is-creator'],
            properties: {},
          },
          ...ADMIN_TOKEN_PERMS,
        ]);

        const tempUser = await utils.createUser({
          email: 't1-5-user@test.com',
          firstname: 'T15',
          lastname: 'User',
          roles: [roleX.code, roleY.code],
        });

        try {
          const rqTemp = await createAuthRequest('t1-5-user@test.com');

          const resToken = await rqTemp({
            url: '/admin/admin-tokens',
            method: 'POST',
            body: {
              name: 't1-5-token',
              adminPermissions: [
                {
                  action: SYNC_ACTION,
                  subject: SYNC_SUBJECT,
                  conditions: ['admin::is-creator'],
                  properties: {},
                },
              ],
            },
          });
          expect(resToken.status).toBe(201);
          const tempToken: { id: Data.ID } = resToken.body.data;

          // Baseline: token should have condition admin::is-creator
          const baselinePerms = await getAdminPermissionsFromDB(tempToken.id);
          const baselinePerm = baselinePerms.find((p) => p.action === SYNC_ACTION);
          expect(baselinePerm).toBeDefined();
          expect(baselinePerm?.conditions).toStrictEqual(['admin::is-creator']);

          // Pure addition to roleY — no deletions in roleY
          await utils.assignPermissionsToRole(roleY.id, [
            { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
          ]);

          // user has SYNC_ACTION from roleX (conditioned) AND roleY (unconditional)
          // → the unconditional permission covers the token → conditions [] → token updated
          const afterPerms = await getAdminPermissionsFromDB(tempToken.id);
          const afterPerm = afterPerms.find((p) => p.action === SYNC_ACTION);
          expect(afterPerm).toBeDefined();
          expect(afterPerm?.conditions).toStrictEqual([]);
        } finally {
          await queryDb(ctx.server, 'admin::user', 'delete', { where: { id: tempUser.id } });
        }
      } finally {
        await queryDb(ctx.server, 'admin::api-token', 'deleteMany', { where: { kind: 'admin' } });
        await queryDb(ctx.server, 'admin::role', 'delete', { where: { id: roleX.id } });
        await queryDb(ctx.server, 'admin::role', 'delete', { where: { id: roleY.id } });
      }
    });

    describe('T1-6 Fields and locales are re-clamped per permission', () => {
      const ownerPermission = (fields: string[], locales: string[], conditions: string[] = []) => ({
        action: SYNC_ACTION,
        subject: SYNC_SUBJECT,
        conditions,
        properties: { fields, locales },
      });

      let tokenFieldsLocales: { id: Data.ID };

      beforeEach(async () => {
        await utils.assignPermissionsToRole(roleA.id, [
          ownerPermission(['title', 'body'], ['en']),
          ...ADMIN_TOKEN_PERMS,
        ]);

        const res = await rqSync({
          url: '/admin/admin-tokens',
          method: 'POST',
          body: {
            name: 'sync-token-fields-locales',
            adminPermissions: [ownerPermission(['title', 'body'], ['en'])],
          },
        });
        expect(res.status).toBe(201);
        tokenFieldsLocales = res.body.data;
      });

      test('One field becomes conditional → token inherits the condition', async () => {
        await utils.assignPermissionsToRole(roleA.id, [
          ownerPermission(['title'], ['en']),
          ownerPermission(['body'], ['en'], ['admin::is-creator']),
          ...ADMIN_TOKEN_PERMS,
        ]);

        const perms = await getAdminPermissionsFromDB(tokenFieldsLocales.id);
        expect(perms).toStrictEqual([{ action: SYNC_ACTION, conditions: ['admin::is-creator'] }]);
      });

      test('One field moves to another locale → token permission deleted', async () => {
        await utils.assignPermissionsToRole(roleA.id, [
          ownerPermission(['title'], ['en']),
          ownerPermission(['body'], ['fr']),
          ...ADMIN_TOKEN_PERMS,
        ]);

        const perms = await getAdminPermissionsFromDB(tokenFieldsLocales.id);
        expect(perms).toStrictEqual([]);
      });
    });
  });

  // ---------------------------------------------------------------------------
  // T1-7 — Token permissions with action parameters
  // ---------------------------------------------------------------------------

  /**
   * The engine registers a permission with action parameters as `<action>?<parameters>`. Token
   * create forces `actionParameters: {}`, so the row is inserted directly, as a token stored
   * before that rule could carry.
   */
  describe('T1-7 Token permissions with action parameters', () => {
    const PARAMETERS = { x: 1 };

    const insertParameterizedTokenPermission = async (tokenId: Data.ID) =>
      queryDb<{ id: Data.ID }>(ctx.server, 'admin::permission', 'create', {
        data: {
          action: SYNC_ACTION_2,
          subject: SYNC_SUBJECT,
          properties: {},
          conditions: [],
          actionParameters: PARAMETERS,
          apiToken: tokenId,
        },
      });

    const findTokenPermission = (id: Data.ID) =>
      queryDb(ctx.server, 'admin::permission', 'findOne', { where: { id } });

    test('Owner loses the action → parameterized token permission deleted', async () => {
      const inserted = await insertParameterizedTokenPermission(tokenA.id);

      await utils.assignPermissionsToRole(roleA.id, [
        { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ...ADMIN_TOKEN_PERMS,
      ]);

      expect(await findTokenPermission(inserted.id)).toBeNull();
      expect((await getAdminPermissionsFromDB(tokenA.id)).map((p) => p.action)).toContain(
        SYNC_ACTION
      );
    });

    test('Owner holds the same action, subject and parameters → kept', async () => {
      const parameterizedRolePermission = {
        action: SYNC_ACTION_2,
        subject: SYNC_SUBJECT,
        conditions: [],
        properties: {},
        actionParameters: PARAMETERS,
      };

      await utils.assignPermissionsToRole(roleA.id, [
        { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        parameterizedRolePermission,
        ...ADMIN_TOKEN_PERMS,
      ]);

      const inserted = await insertParameterizedTokenPermission(tokenA.id);

      // Any role change re-syncs the token
      await utils.assignPermissionsToRole(roleA.id, [
        parameterizedRolePermission,
        ...ADMIN_TOKEN_PERMS,
      ]);

      expect(await findTokenPermission(inserted.id)).toMatchObject({
        action: SYNC_ACTION_2,
        actionParameters: PARAMETERS,
      });
      expect((await getAdminPermissionsFromDB(tokenA.id)).map((p) => p.action)).not.toContain(
        SYNC_ACTION
      );
    });
  });

  // ---------------------------------------------------------------------------
  // T2 — User-role binding changed (admin::user afterUpdate lifecycle)
  // ---------------------------------------------------------------------------

  describe('T2 — User-role binding changed', () => {
    test('T2-1 Remove role from user → token permissions from that role deleted', async () => {
      // Strip all roles from syncUser
      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: syncUserId },
        data: { roles: [] },
      });

      const perms = await getAdminPermissionsFromDB(tokenA.id);
      const actions = perms.map((p) => p.action);
      expect(actions).not.toContain(SYNC_ACTION);
    });

    test('T2-2 Add role to user → existing token unaffected (no expansion)', async () => {
      // Add roleB to syncUser (who currently only has roleA)
      // Token was created with SYNC_ACTION only; sync is not expansive
      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: syncUserId },
        data: { roles: [roleA.id, roleB.id] },
      });

      const perms = await getAdminPermissionsFromDB(tokenA.id);
      const actions = perms.map((p) => p.action);
      expect(actions).toContain(SYNC_ACTION);
      expect(actions).not.toContain(SYNC_ACTION_2);
    });

    test('T2-3 Multi-role: remove one role that also grants SYNC_ACTION via the other', async () => {
      // syncUserBoth starts with roleA + roleB; remove roleA
      // roleB still grants SYNC_ACTION → tokenBoth should keep it
      await queryDb(ctx.server, 'admin::user', 'update', {
        where: { id: syncUserBothId },
        data: { roles: [roleB.id] },
      });

      const perms = await getAdminPermissionsFromDB(tokenBoth.id);
      const actions = perms.map((p) => p.action);
      expect(actions).toContain(SYNC_ACTION);
    });

    test('T2-4 Assign role with conditioned permission → token condition applied when only conditioned role grants it', async () => {
      const roleC = await utils.createRole({
        name: 'sync-test-role-c',
        description: 'Role C with conditioned SYNC_ACTION',
      });

      try {
        await utils.assignPermissionsToRole(roleC.id, [
          {
            action: SYNC_ACTION,
            subject: SYNC_SUBJECT,
            conditions: ['admin::is-creator'],
            properties: {},
          },
        ]);

        // Add roleC to syncUser first so token keeps SYNC_ACTION when we remove it from roleA
        await queryDb(ctx.server, 'admin::user', 'update', {
          where: { id: syncUserId },
          data: { roles: [roleA.id, roleC.id] },
        });

        // Strip SYNC_ACTION from roleA → sync runs; only roleC grants it (with condition) → token condition updated
        await utils.assignPermissionsToRole(roleA.id, [...ADMIN_TOKEN_PERMS]);

        const perms = await getAdminPermissionsFromDB(tokenA.id);
        const syncPerm = perms.find((p) => p.action === SYNC_ACTION);
        expect(syncPerm).toBeDefined();
        expect(syncPerm?.conditions).toStrictEqual(['admin::is-creator']);
      } finally {
        await queryDb(ctx.server, 'admin::role', 'delete', { where: { id: roleC.id } });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // T3 — Role deleted (admin::role beforeDelete/afterDelete lifecycles)
  // ---------------------------------------------------------------------------

  describe('T3 — Role deleted', () => {
    test('T3-1 Delete role → only permissions sourced from that role are removed; others survive', async () => {
      // Create two throw-away roles for a fresh tempUser
      const tempRoleKept = await utils.createRole({
        name: 'sync-temp-role-kept',
        description: 'Temp role that will be kept',
      });
      const tempRoleDeleted = await utils.createRole({
        name: 'sync-temp-role-deleted',
        description: 'Temp role that will be deleted',
      });

      try {
        // tempRoleKept: grants SYNC_ACTION + admin-tokens CRUD
        await utils.assignPermissionsToRole(tempRoleKept.id, [
          { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
          ...ADMIN_TOKEN_PERMS,
        ]);

        // tempRoleDeleted: grants SYNC_ACTION_2 only
        await utils.assignPermissionsToRole(tempRoleDeleted.id, [
          { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ]);

        const tempUser = await utils.createUser({
          email: 'sync-temp-user@test.com',
          firstname: 'Temp',
          lastname: 'SyncUser',
          roles: [tempRoleKept.code, tempRoleDeleted.code],
        });

        try {
          const tempRq = await createAuthRequest('sync-temp-user@test.com');

          // Create a token with both SYNC_ACTION and SYNC_ACTION_2
          const createRes = await tempRq({
            url: '/admin/admin-tokens',
            method: 'POST',
            body: {
              name: 'sync-temp-token',
              adminPermissions: [
                { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
                { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
              ],
            },
          });
          expect(createRes.status).toBe(201);
          const tempToken = createRes.body.data;

          // The role service's deleteByIds requires 0 users (checkRolesIdForDeletion).
          // We bypass it by calling strapi.db.query directly so the beforeDelete/afterDelete
          // lifecycles fire while tempUser still holds tempRoleDeleted, exercising the sync path.
          // Role permissions are cleaned up manually first (mirrors what deleteByIds does internally).
          await queryDb(ctx.server, 'admin::permission', 'deleteMany', {
            where: { role: { id: tempRoleDeleted.id } },
          });
          await queryDb(ctx.server, 'admin::role', 'delete', {
            where: { id: tempRoleDeleted.id },
          });

          const perms = await getAdminPermissionsFromDB(tempToken.id);
          const actions = perms.map((p) => p.action);

          // SYNC_ACTION still covered by tempRoleKept → must survive
          expect(actions).toContain(SYNC_ACTION);
          // SYNC_ACTION_2 was exclusively from tempRoleDeleted → must be gone
          expect(actions).not.toContain(SYNC_ACTION_2);
        } finally {
          await utils.deleteUserById(tempUser.id);
        }
      } finally {
        // Clean up roles that may still exist
        const kept = await queryDb(ctx.server, 'admin::role', 'findOne', {
          where: { id: tempRoleKept.id },
        });
        if (kept !== null && kept !== undefined) {
          await queryDb(ctx.server, 'admin::role', 'delete', { where: { id: tempRoleKept.id } });
        }
      }
    });

    test("T3-2 Super-admin's tokens are never touched by sync", async () => {
      const superAdminRole = await utils.getSuperAdminRole();

      // Create a super-admin user with a token
      const saUser = await utils.createUser({
        email: 'sync-sa-user@test.com',
        firstname: 'SA',
        lastname: 'SyncUser',
        roles: [superAdminRole.code],
      });

      try {
        const saRq = await createAuthRequest('sync-sa-user@test.com');

        const createRes = await saRq({
          url: '/admin/admin-tokens',
          method: 'POST',
          body: {
            name: 'sync-sa-token',
            adminPermissions: [],
          },
        });
        expect(createRes.status).toBe(201);
        const saToken = createRes.body.data;

        // No role holds it with these parameters: a sync that ran would delete it (T1-7)
        await queryDb(ctx.server, 'admin::permission', 'create', {
          data: {
            action: SYNC_ACTION_2,
            subject: SYNC_SUBJECT,
            properties: {},
            conditions: [],
            actionParameters: { x: 1 },
            apiToken: saToken.id,
          },
        });
        const before = await getAdminPermissionsFromDB(saToken.id);
        expect(before).toStrictEqual([{ action: SYNC_ACTION_2, conditions: [] }]);

        // Trigger syncPermissionsForUser directly for the SA user.
        // The guard inside syncPermissionsForUser skips super-admins entirely.
        await runInServer(ctx.server, SCRIPT, 'syncPermissionsForUser', { userId: saUser.id });

        // SA token permissions must be unchanged (sync skips super-admins)
        const perms = await getAdminPermissionsFromDB(saToken.id);
        expect(perms).toStrictEqual(before);
      } finally {
        await utils.deleteUserById(saUser.id);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // T5 — User or role deleted with a `where` that has no `id`
  // ---------------------------------------------------------------------------

  describe('T5 — Deleted by a field other than id', () => {
    test('T5-1 Delete user by email → user and its admin tokens are gone', async () => {
      const email = 'sync-delete-by-email@test.com';

      const user = await utils.createUser({
        email,
        firstname: 'DeleteByEmail',
        lastname: 'User',
        roles: [roleA.code],
      });

      try {
        const rq = await createAuthRequest(email);
        const createRes = await rq({
          url: '/admin/admin-tokens',
          method: 'POST',
          body: {
            name: 'sync-delete-by-email-token',
            adminPermissions: [
              { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
            ],
          },
        });
        expect(createRes.status).toBe(201);
        const token = createRes.body.data;

        await queryDb(ctx.server, 'admin::user', 'delete', { where: { email } });

        expect(
          await queryDb(ctx.server, 'admin::user', 'findOne', { where: { id: user.id } })
        ).toBeNull();
        expect(
          await queryDb(ctx.server, 'admin::api-token', 'findOne', { where: { id: token.id } })
        ).toBeNull();
      } finally {
        const remaining = await queryDb(ctx.server, 'admin::user', 'findOne', {
          where: { id: user.id },
        });
        if (remaining !== null) {
          await queryDb(ctx.server, 'admin::api-token', 'deleteMany', {
            where: { adminUserOwner: { id: user.id } },
          });
          await queryDb(ctx.server, 'admin::user', 'delete', { where: { id: user.id } });
        }
      }
    });

    test('T5-2 Delete role by code → its users’ token permissions are re-synced', async () => {
      const email = 'sync-delete-role-by-code@test.com';

      const tempRoleDeleted = await utils.createRole({
        name: 'sync-temp-role-deleted-by-code',
        description: 'Temp role that will be deleted by code',
      });

      try {
        // roleA keeps SYNC_ACTION and the admin-tokens actions; only the deleted role grants SYNC_ACTION_2
        await utils.assignPermissionsToRole(roleA.id, [
          { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
          ...ADMIN_TOKEN_PERMS,
        ]);
        await utils.assignPermissionsToRole(tempRoleDeleted.id, [
          { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
        ]);

        const tempUser = await utils.createUser({
          email,
          firstname: 'Temp',
          lastname: 'SyncUser',
          roles: [roleA.code, tempRoleDeleted.code],
        });

        try {
          const tempRq = await createAuthRequest(email);
          const createRes = await tempRq({
            url: '/admin/admin-tokens',
            method: 'POST',
            body: {
              name: 'sync-temp-token-role-by-code',
              adminPermissions: [
                { action: SYNC_ACTION, subject: SYNC_SUBJECT, conditions: [], properties: {} },
                { action: SYNC_ACTION_2, subject: SYNC_SUBJECT, conditions: [], properties: {} },
              ],
            },
          });
          expect(createRes.status).toBe(201);
          const tempToken = createRes.body.data;

          // Same bypass as T3-1, so the lifecycles fire while tempUser still holds the role
          await queryDb(ctx.server, 'admin::permission', 'deleteMany', {
            where: { role: { id: tempRoleDeleted.id } },
          });
          await queryDb(ctx.server, 'admin::role', 'delete', {
            where: { code: tempRoleDeleted.code },
          });

          expect(
            await queryDb(ctx.server, 'admin::role', 'findOne', {
              where: { id: tempRoleDeleted.id },
            })
          ).toBeNull();
          const actions = (await getAdminPermissionsFromDB(tempToken.id)).map((p) => p.action);
          expect(actions).toContain(SYNC_ACTION);
          expect(actions).not.toContain(SYNC_ACTION_2);
        } finally {
          await utils.deleteUserById(tempUser.id);
        }
      } finally {
        const remaining = await queryDb(ctx.server, 'admin::role', 'findOne', {
          where: { id: tempRoleDeleted.id },
        });
        if (remaining !== null) {
          await queryDb(ctx.server, 'admin::role', 'delete', {
            where: { id: tempRoleDeleted.id },
          });
        }
      }
    });
  });

  /**
   * Token permissions stored under an earlier rule, or edited while the server was down, are
   * re-clamped to the owner's ceiling when the server starts, without a role or user change.
   * Kept last: it restarts the server the request helpers above were created against.
   */
  describe('T4 — Server start', () => {
    test('T4-1 Re-clamps existing admin token permissions on startup', async () => {
      // `title` and `body` are held under different conditions, so no single condition covers both
      await utils.assignPermissionsToRole(roleA.id, [
        {
          action: SYNC_ACTION,
          subject: SYNC_SUBJECT,
          conditions: ['admin::is-creator'],
          properties: { fields: ['title'] },
        },
        {
          action: SYNC_ACTION,
          subject: SYNC_SUBJECT,
          conditions: ['admin::has-same-role-as-creator'],
          properties: { fields: ['body'] },
        },
        // With fields and locales: on a localized type, the startup cleanup removes role
        // permissions that have neither
        {
          action: SYNC_ACTION_2,
          subject: SYNC_SUBJECT,
          conditions: [],
          properties: { fields: ['title'], locales: null },
        },
        ...ADMIN_TOKEN_PERMS,
      ]);

      // Start from an empty token so the role sync above does not pre-empt the startup pass
      await queryDb(ctx.server, 'admin::permission', 'deleteMany', {
        where: { apiToken: tokenA.id },
      });

      const forge = (permission: {
        action: string;
        properties: Record<string, unknown>;
        conditions: string[];
      }) =>
        queryDb<{ id: Data.ID }>(ctx.server, 'admin::permission', 'create', {
          data: { ...permission, subject: SYNC_SUBJECT, actionParameters: {}, apiToken: tokenA.id },
        });

      // Recombined: no owner condition covers both fields
      const recombined = await forge({
        action: SYNC_ACTION,
        properties: { fields: ['title', 'body'] },
        conditions: [],
      });
      // Drifted: the owner holds it unconditionally, so it inherits no condition
      const drifted = await forge({
        action: SYNC_ACTION_2,
        properties: { fields: ['title'], locales: null },
        conditions: ['admin::is-creator'],
      });
      // Held as is by the owner
      const held = await forge({
        action: SYNC_ACTION,
        properties: { fields: ['title'] },
        conditions: ['admin::is-creator'],
      });

      expect(await getAdminPermissionsFromDB(tokenA.id)).toHaveLength(3);

      await ctx.server.stop();
      ctx.server = await startServer(ctx.app, { port, database: ctx.database });

      const findPermission = (id: Data.ID) =>
        queryDb(ctx.server, 'admin::permission', 'findOne', { where: { id } });

      expect(await findPermission(recombined.id)).toBeNull();
      expect(await findPermission(drifted.id)).toMatchObject({
        action: SYNC_ACTION_2,
        properties: { fields: ['title'], locales: null },
        conditions: [],
      });
      expect(await findPermission(held.id)).toMatchObject({
        action: SYNC_ACTION,
        properties: { fields: ['title'] },
        conditions: ['admin::is-creator'],
      });
      expect(await getAdminPermissionsFromDB(tokenA.id)).toHaveLength(2);
    });
  });
});
