/**
 * Pins the runtime shape of the `admin::user` service results that `strapi.db.query` infers as
 * `any`, against `AdminUser` (`packages/core/admin/shared/contracts/shared.ts`). The contract of
 * `admin::user` in `packages/core/admin/server/src/types/index.ts` relies on what these tests
 * record. CE and EE implement `updateById`, `deleteById` and `deleteByIds` separately: the suite
 * runs in both editions. The service is what this file tests, so it calls it through a server
 * script.
 */
import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  editionFromEnv,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

const edition = editionFromEnv() === 'ee' ? 'EE' : 'CE';

const MISSING_ID: Data.ID = 999999;

interface CreatedUser {
  id: Data.ID;
  email: string;
}

/** An `admin::user` row: every `AdminUser` key but `roles`, plus the document keys */
const userRow = () => ({
  id: expect.any(Number),
  documentId: expect.any(String),
  firstname: expect.any(String),
  lastname: expect.any(String),
  username: null,
  email: expect.any(String),
  password: expect.any(String),
  resetPasswordToken: null,
  resetPasswordTokenExpiresAt: null,
  registrationToken: null,
  registrationTokenExpiresAt: null,
  isActive: true,
  blocked: false,
  preferedLanguage: null,
  locale: null,
  createdAt: expect.any(String),
  updatedAt: expect.any(String),
  publishedAt: expect.any(String),
});

/** An `admin::role` row, as `populate: ['roles']` adds it: `AdminRole` without its relations */
const roleRow = (code: string) => ({
  id: expect.any(Number),
  documentId: expect.any(String),
  name: expect.any(String),
  code,
  description: expect.any(String),
  locale: null,
  createdAt: expect.any(String),
  updatedAt: expect.any(String),
  publishedAt: expect.any(String),
});

/** `AdminUser`: the row with its roles */
const adminUser = (roleCode: string) => ({ ...userRow(), roles: [roleRow(roleCode)] });

describe(`Admin user service results (api, ${edition})`, () => {
  let ctx: TestApp;
  let editorRoleId: Data.ID;
  let editorCode: string;
  let sequence = 0;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'admin-user-service-results', action, args);

  // Resolves to what the service resolved to
  const service = async (method: string, ...args: unknown[]) => {
    const result = await run<{ value?: unknown }>('call', { method, args });
    return result.value;
  };

  /** A user with only the editor role, so that deleting it never removes the last super admin */
  const createEditor = async () => {
    sequence += 1;
    return run<CreatedUser>('createUser', {
      user: {
        email: `admin-user-results-${sequence}@test.com`,
        firstname: 'Results',
        lastname: `User ${sequence}`,
        password: 'Password123',
        roles: [editorRoleId],
      },
    });
  };

  beforeAll(async () => {
    // The default seed plan has a super admin of its own, so the editors are never the last one
    ctx = await setupApp({
      name: 'admin-user-service-results',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-user-service-results.js'));
      },
    });

    const editorRole = await queryDb<{ id: Data.ID; code: string }>(
      ctx.server,
      'admin::role',
      'findOne',
      { where: { code: 'strapi-editor' } }
    );
    editorRoleId = editorRole.id;
    editorCode = editorRole.code;
  });

  afterAll(stopAllServers);

  // `getCurrentActiveUserCount` only exists in the EE service
  test(`runs the ${edition} service`, async () => {
    expect(await run('isEEUserService')).toBe(edition === 'EE');
  });

  describe('findOne', () => {
    test('with the default populate resolves an AdminUser with its roles', async () => {
      const user = await createEditor();

      expect(await service('findOne', user.id)).toStrictEqual(adminUser(editorCode));
    });

    test('with populate [] resolves the row without roles', async () => {
      const user = await createEditor();

      expect(await service('findOne', user.id, [])).toStrictEqual(userRow());
    });

    test('resolves null for a missing user', async () => {
      expect(await service('findOne', MISSING_ID)).toBeNull();
    });
  });

  describe('findOneByEmail', () => {
    test('without populate resolves the row without roles', async () => {
      const user = await createEditor();

      expect(await service('findOneByEmail', user.email)).toStrictEqual(userRow());
    });

    test('resolves null for a missing email', async () => {
      expect(await service('findOneByEmail', 'admin-user-results-missing@test.com')).toBeNull();
    });
  });

  describe('updateById', () => {
    test('resolves the updated AdminUser with its roles', async () => {
      const user = await createEditor();

      expect(await service('updateById', user.id, { firstname: 'Updated' })).toStrictEqual({
        ...adminUser(editorCode),
        id: user.id,
        firstname: 'Updated',
      });
    });

    test('with a new password resolves the updated AdminUser with its roles', async () => {
      const user = await createEditor();

      expect(await service('updateById', user.id, { password: 'NewPassword123' })).toStrictEqual({
        ...adminUser(editorCode),
        id: user.id,
      });
    });

    test('resolves null for a missing user', async () => {
      expect(await service('updateById', MISSING_ID, { firstname: 'Missing' })).toBeNull();
    });
  });

  describe('deleteById', () => {
    test('resolves the deleted AdminUser with its roles', async () => {
      const user = await createEditor();

      expect(await service('deleteById', user.id)).toStrictEqual({
        ...adminUser(editorCode),
        id: user.id,
      });
    });

    test('resolves null for a missing user', async () => {
      expect(await service('deleteById', MISSING_ID)).toBeNull();
    });
  });

  describe('deleteByIds', () => {
    test('resolves the deleted AdminUsers with their roles, in the order of the IDs', async () => {
      const first = await createEditor();
      const second = await createEditor();

      expect(await service('deleteByIds', [second.id, first.id])).toStrictEqual([
        { ...adminUser(editorCode), id: second.id },
        { ...adminUser(editorCode), id: first.id },
      ]);
    });

    // The deleted list never holds null: an ID that matches no user is skipped
    test('skips a missing user', async () => {
      const user = await createEditor();

      expect(await service('deleteByIds', [MISSING_ID, user.id])).toStrictEqual([
        { ...adminUser(editorCode), id: user.id },
      ]);
    });
  });
});
