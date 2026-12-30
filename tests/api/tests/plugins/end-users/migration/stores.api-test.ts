/**
 * The migration's stores and admin side: what Users & Permissions kept in its settings, emails and
 * providers, what the admin roles and the Content Manager held on it, and the finished record.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryDb, runInServer, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, createClient } from '../../../helpers';
import {
  callService,
  migrate,
  migrationRecord,
  migrationReport,
  storeGet,
  type MigrationRecord,
  type ReportItem,
} from '../utils/migration-app';
import { clearSentEmails, emailsAfter } from '../utils/setup-end-users-app';
import {
  setupUsersPermissionsProject,
  type UsersPermissionsProject,
  type UsersPermissionsProjectApp,
} from '../utils/users-permissions-project';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ORIGIN = 'https://app.example.test';
const UP = 'plugin::users-permissions';
const CM_READ = 'plugin::content-manager.explorer.read';
const STORES = 'stores';

describe('migration from users-permissions: stores, admin side and finish', () => {
  let ctx: UsersPermissionsProjectApp;
  let project: UsersPermissionsProject;

  const endUsers = (service: string, method: string, ...args: unknown[]) =>
    callService<Record<string, any>>(ctx.server, { plugin: 'end-users', service }, method, ...args);
  const settings = () => endUsers('settings', 'get');
  const providers = (id: string) => endUsers('provider', 'get', id);
  const templates = (key: string) =>
    callService<{ isDefault: boolean; html: string }>(
      ctx.server,
      { plugin: 'email', service: 'templates' },
      'get',
      key
    );
  const report = () => migrationReport(ctx.server) as Promise<{ items: ReportItem[] }>;
  const reportItem = async (id: string) => (await report()).items.find((item) => item.id === id);

  beforeAll(async () => {
    ctx = await setupUsersPermissionsProject({ name: 'end-users-migration-stores' });
    ({ project } = ctx);
    await migrate(ctx, { scripts: [path.join(__dirname, 'server', `${STORES}.js`)] });
  });

  afterAll(stopAllServers);

  it('carries sign-up, verification, both redirects and the default role into the settings', async () => {
    const { signUp, redirects } = await settings();

    expect(signUp.enabled).toBe(true);
    expect(signUp.requireEmailVerification).toBe(true);
    expect(redirects.emailVerified).toBe(`${ORIGIN}/confirmed`);
    expect(redirects.passwordReset).toBe(`${ORIGIN}/reset`);
    expect(signUp.defaultRoles).toEqual([project.roles.authenticated.documentId]);
  });

  it('keeps company as a registration field and lists nickname', async () => {
    expect((await settings()).signUp.registrationFields).toEqual(['company']);
    expect(await reportItem('registration-field-dropped:all')).toMatchObject({
      refs: ['nickname'],
    });
  });

  it('stores the translated reset template through the email plugin, so it sends as stored', async () => {
    const stored = await templates('end-users.reset-password');

    expect(stored.isDefault).toBe(false);
    expect(stored.html).toBe('<p>Hi {{ user.name }}: {{ url }}</p>');

    await clearSentEmails(ctx.server);

    const res = await createClient(ctx.server).post('/api/auth/forgot-password', {
      body: { email: project.users.alice.email.toLowerCase() },
    });

    expect(res.status).toBe(200);

    const [email] = await emailsAfter(ctx.server, 1, 3000);

    expect(email.subject).toBe('Reset your password');
    expect(email.html).toMatch(/^<p>Hi Alice: https?:\/\/[^<]+<\/p>$/);
  });

  it('keeps the default verification template and lists SERVER_URL', async () => {
    expect((await templates('end-users.verify-email')).isDefault).toBe(true);
    expect(await reportItem('template-untranslated:end-users.verify-email')).toMatchObject({
      refs: ['SERVER_URL'],
    });
  });

  it('stores github with its secret encrypted and shows the connect callback', async () => {
    const github = await providers('github');

    expect(github).toMatchObject({ clientId: 'gh-client', enabled: true, clientSecretSet: true });
    expect(github.redirectUri.endsWith('/api/connect/github/callback')).toBe(true);

    const stored = await storeGet<Record<string, { clientSecret: string }>>(
      ctx.server,
      'providers'
    );

    expect(stored.github.clientSecret).not.toBe(project.githubSecret);
    expect(
      await callService(
        ctx.server,
        { service: 'admin::encryption' },
        'decrypt',
        stored.github.clientSecret
      )
    ).toBe(project.githubSecret);
  });

  it('stores auth0 with tenant.auth0.com and twitter disabled, and lists instagram', async () => {
    // The provider service keeps a provider only with its credentials complete, a disabled one too:
    // these two come without, so they stay off and the report says what each needs
    expect((await providers('auth0')).enabled).toBe(false);
    expect((await providers('twitter')).enabled).toBe(false);
    const item = (await reportItem('provider-needs-input:auth0')) as {
      message: string;
      refs: string[];
    };

    expect(item.refs).toEqual(['clientId', 'clientSecret']);
    // What Users & Permissions held is on the item, for the admin to copy
    expect(item.message).toContain('domain: tenant.auth0.com');
    expect(await reportItem('provider-needs-input:twitter')).toMatchObject({
      refs: ['clientId', 'clientSecret'],
    });
    expect(await reportItem('provider-not-supported:instagram')).toMatchObject({
      severity: 'action',
    });
  });

  it('lets the Editor admin role keep its end-user permissions', async () => {
    const rq = await createAdminClient(ctx.server, project.adminEditor);

    expect((await rq.get('/end-users/roles')).status).toBe(200);
    expect((await rq.get('/end-users/providers')).status).toBe(200);

    const rows = (await queryDb(ctx.server, 'admin::permission', 'findMany', {
      where: { action: { $startsWith: UP } },
      populate: ['role'],
    })) as Array<{ role?: unknown }>;

    // The tokens' own rows are the tokens'; the admin roles keep none
    expect(rows.filter((row) => row.role)).toEqual([]);
  });

  it('gives the Editor role the moved fields on the profile', async () => {
    const rows = (await queryDb(ctx.server, 'admin::permission', 'findMany', {
      where: { action: CM_READ, subject: 'plugin::end-users.profile' },
      populate: ['role'],
    })) as Array<{ properties: { fields: string[] }; role: { code: string } }>;
    const editor = rows.find((row) => row.role?.code === 'strapi-editor');

    expect(editor?.properties.fields).toContain('company');

    const old = await queryDb(ctx.server, 'admin::permission', 'count', {
      where: { subject: `${UP}.user` },
    });

    expect(old).toBe(0);
  });

  it('records the migration as completed with a cutover, and old tokens are accepted', async () => {
    expect(await migrationRecord(ctx.server)).toMatchObject({
      status: 'completed',
      attempt: 1,
      cutoverAt: expect.any(String),
      claim: null,
    });

    const res = await createClient(ctx.server).get('/api/users/me', {
      headers: { Authorization: `Bearer ${project.oldTokens.legacyJwt}` },
    });

    expect(res.status).toBe(200);
  });

  it('stores a report with no seeded address, username or provider secret', async () => {
    const stored = await report();
    const json = JSON.stringify(stored);

    for (const user of Object.values(project.users)) {
      expect(json).not.toContain(user.email);
      expect(json).not.toMatch(new RegExp(`\\b${escapeRegExp(user.username)}\\b`));
    }

    expect(json).not.toContain(project.githubSecret);

    const kinds = new Set(stored.items.map((item) => item.kind));

    for (const kind of [
      'duplicate-email',
      'provider-needs-input',
      'provider-not-supported',
      'template-untranslated',
      'api-token',
      'username-native-refused',
      'user-email-read-only',
    ]) {
      expect(kinds).toContain(kind);
    }
  });

  it('a second start waits for the claim and finds the migration complete', async () => {
    // Only one of two starts gets the claim
    expect(await runInServer(ctx.server, STORES, 'claimTwice')).toEqual({
      first: true,
      second: false,
    });

    // Another start holds it, and the migration is not finished as far as this one can tell
    const finished = await runInServer<MigrationRecord>(ctx.server, STORES, 'startWaitingStart');

    // The start says so once it has been refused the claim and is waiting: that, not a pause, is
    // what shows it is held back
    expect(await runInServer(ctx.server, STORES, 'waitingStatus', { timeout: 10_000 })).toEqual({
      announced: true,
      settled: false,
    });

    // The other start finishes
    expect(await runInServer(ctx.server, STORES, 'finishOtherStart')).toMatchObject({
      status: 'completed',
      completedAt: finished?.completedAt,
      completedSteps: finished?.completedSteps,
    });
  }, 30_000);
});
