import type { Data } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

interface AuditLog {
  payload: Record<string, unknown>;
  user: { id: Data.ID };
}

const actingAdmin = {
  email: 'locales-audit-actor@test.com',
  firstname: 'Locales',
  lastname: 'Actor',
  password: 'Password123',
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'i18n-locales-audit-logs',
    // The requests run as an admin of our own rather than the default super admin: with
    // only one admin in the database, asserting the recorded actor proves nothing, since
    // every implementation records the only user there is.
    seed: { adminUsers: [SUPER_ADMIN, { ...actingAdmin, roles: ['strapi-super-admin'] }] },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'audit-logs',
  () => ctx?.server,
  'Locales in audit logs (api)',
  () => {
    let rq: Client;
    let actingAdminId: Data.ID;
    let defaultLocale: { id: Data.ID; code: string };

    const expectedActor = () => ({
      type: 'admin-user',
      user: { id: actingAdminId, email: actingAdmin.email, name: 'Locales Actor' },
    });

    const findLogs = async (action: string) =>
      queryDb<AuditLog[]>(ctx.server, 'admin::audit-log', 'findMany', {
        where: { action },
        populate: ['user'],
        orderBy: { id: 'asc' },
      });

    // The audit row is written before the response returns, so a single read is enough:
    // nothing here runs in a transaction that would defer the write past the request.
    const expectExactlyOneLog = async (action: string) => {
      const logs = await findLogs(action);
      expect(logs).toHaveLength(1);
      return logs[0];
    };

    const expectNoLog = async (action: string) => {
      expect(await findLogs(action)).toHaveLength(0);
    };

    const clearAuditLogs = async () => {
      await queryDb(ctx.server, 'admin::audit-log', 'deleteMany');
    };

    // The value `strapi.store({ type: 'plugin', name: 'i18n' }).set({ key: 'default_locale' })` writes
    const resetDefaultLocale = async () => {
      await queryDb(ctx.server, 'strapi::core-store', 'update', {
        where: { key: 'plugin_i18n_default_locale' },
        data: { value: JSON.stringify('en') },
      });
    };

    // isDefault is required by the create validation, so it is always sent.
    const createLocale = async (body: Record<string, unknown>) => {
      const res = await rq.post('/i18n/locales', {
        body: { isDefault: false, ...body },
      });
      expect(res.status).toBe(200);
      return res.body;
    };

    beforeAll(async () => {
      actingAdminId = ctx.seeded.adminUsers.find((user) => user.email === actingAdmin.email)!.id;
      rq = await createAdminClient(ctx.server, actingAdmin);

      const row = await queryDb<{ id: Data.ID; code: string }>(
        ctx.server,
        'plugin::i18n.locale',
        'findOne',
        { where: { code: 'en' } }
      );
      defaultLocale = { id: row.id, code: row.code };
    });

    beforeEach(async () => {
      // Locales are global state shared by every test, so each one starts from the
      // single default locale rather than inheriting what the previous test left.
      await resetDefaultLocale();
      await queryDb(ctx.server, 'plugin::i18n.locale', 'deleteMany', {
        where: { code: { $ne: 'en' } },
      });
      await clearAuditLogs();
    });

    describe('locale.create', () => {
      test('records the creation with the actor snapshot and the locale as resource', async () => {
        const locale = await createLocale({ code: 'fr', name: 'French (fr)' });

        const log = await expectExactlyOneLog('locale.create');
        expect(log.payload).toEqual({
          action: 'locale.create',
          date: expect.any(String),
          actor: expectedActor(),
          origin: 'admin-panel',
          resource: { type: 'locale', id: locale.id, name: 'French (fr)', code: 'fr' },
          details: { isDefault: false },
        });
        expect(log.user.id).toBe(actingAdminId);
      });

      test('records a locale created as the default one', async () => {
        const locale = await createLocale({ code: 'es', name: 'Spanish (es)', isDefault: true });

        const log = await expectExactlyOneLog('locale.create');
        expect(log.payload.details).toEqual({ isDefault: true });
        expect(log.payload.resource).toEqual({
          type: 'locale',
          id: locale.id,
          name: 'Spanish (es)',
          code: 'es',
        });

        // The controller creates the locale and switches the default separately, so one
        // request records both. locale.create states the intent; this row is the switch.
        const defaultLog = await expectExactlyOneLog('locale.default.update');
        expect(defaultLog.payload.details).toEqual({
          changes: {
            defaultLocale: { before: defaultLocale, after: { id: locale.id, code: 'es' } },
          },
        });
      });
    });

    describe('locale.update', () => {
      test('records a name change with its previous value', async () => {
        const locale = await createLocale({ code: 'fr', name: 'French (old)' });
        await clearAuditLogs();

        const res = await rq.put(`/i18n/locales/${locale.id}`, {
          body: { name: 'French (France)' },
        });
        expect(res.status).toBe(200);

        const log = await expectExactlyOneLog('locale.update');
        expect(log.payload).toEqual({
          action: 'locale.update',
          date: expect.any(String),
          actor: expectedActor(),
          origin: 'admin-panel',
          resource: { type: 'locale', id: locale.id, name: 'French (France)', code: 'fr' },
          details: { changes: { name: { before: 'French (old)', after: 'French (France)' } } },
        });
        expect(log.user.id).toBe(actingAdminId);
      });

      test('records nothing when the name does not change', async () => {
        const locale = await createLocale({ code: 'fr', name: 'French (fr)' });
        await clearAuditLogs();

        const res = await rq.put(`/i18n/locales/${locale.id}`, {
          body: { name: 'French (fr)' },
        });
        expect(res.status).toBe(200);

        await expectNoLog('locale.update');
      });
    });

    describe('locale.delete', () => {
      test('records the deletion with the locale as resource and no details', async () => {
        const locale = await createLocale({ code: 'fr', name: 'French (fr)' });
        await clearAuditLogs();

        const res = await rq.delete(`/i18n/locales/${locale.id}`);
        expect(res.status).toBe(200);

        const log = await expectExactlyOneLog('locale.delete');
        expect(log.payload).toEqual({
          action: 'locale.delete',
          date: expect.any(String),
          actor: expectedActor(),
          origin: 'admin-panel',
          resource: { type: 'locale', id: locale.id, name: 'French (fr)', code: 'fr' },
        });
        expect(log.user.id).toBe(actingAdminId);
      });
    });

    describe('locale.default.update', () => {
      test('records the switch with both locales and the new default as resource', async () => {
        const locale = await createLocale({ code: 'fr', name: 'French (fr)' });
        await clearAuditLogs();

        const res = await rq.put(`/i18n/locales/${locale.id}`, {
          body: { name: 'French (fr)', isDefault: true },
        });
        expect(res.status).toBe(200);

        const log = await expectExactlyOneLog('locale.default.update');
        expect(log.payload).toEqual({
          action: 'locale.default.update',
          date: expect.any(String),
          actor: expectedActor(),
          origin: 'admin-panel',
          resource: { type: 'locale', id: locale.id, name: 'French (fr)', code: 'fr' },
          details: {
            changes: {
              defaultLocale: { before: defaultLocale, after: { id: locale.id, code: 'fr' } },
            },
          },
        });
        expect(log.user.id).toBe(actingAdminId);
      });

      test('records nothing when the locale is already the default one', async () => {
        const res = await rq.put(`/i18n/locales/${defaultLocale.id}`, {
          body: { name: 'English (en)', isDefault: true },
        });
        expect(res.status).toBe(200);

        await expectNoLog('locale.default.update');
      });
    });
  }
);
