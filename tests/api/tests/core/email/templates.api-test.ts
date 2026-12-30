import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

const KEY = 'api-test.reset-password';

const definition = {
  defaults: {
    subject: 'Reset for {{ user.name }}',
    html: '<p>{{ url }}</p>',
    text: '{{ url }}',
  },
  variables: ['user.name', 'url'],
  description: 'API test template',
};

const SECRET_KEY = 'api-test.secret-link';

const secretDefinition = {
  defaults: {
    subject: 'Your link',
    html: '<p><a href="{{ url }}">Open</a></p>',
    text: '{{ url }}',
  },
  variables: [{ name: 'url', secret: true }],
  description: 'API test template with a secret variable',
};

const TEMPLATE_UID = 'plugin::email.template';
const SCRIPT = 'email-templates';

const restrictedUser = {
  email: 'email-templates-restricted@user.io',
  password: ['Restricted', '123'].join(''),
  firstname: 'Restricted',
  lastname: 'Admin',
  roles: ['email-templates-restricted'],
};

// No existing API file covers the email plugin, so templates get their own file.
describe('Email templates (admin API)', () => {
  let ctx: TestApp;
  let admin: Client;
  let restricted: Client;

  const sent = () => runInServer<Array<Record<string, unknown>>>(ctx.server, SCRIPT, 'sent');
  const resetSent = () => runInServer(ctx.server, SCRIPT, 'reset');
  const recordLog = (level: string) => runInServer(ctx.server, SCRIPT, 'recordLog', { level });
  const releaseLog = (level: string) =>
    runInServer<string[]>(ctx.server, SCRIPT, 'releaseLog', { level });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'email-templates',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/email-templates.js'));
      },
      seed: {
        adminRoles: [{ name: 'email-templates-restricted', code: 'email-templates-restricted' }],
        adminUsers: [SUPER_ADMIN, restrictedUser],
      },
    });

    admin = await createAdminClient(ctx.server, SUPER_ADMIN);
    restricted = await createAdminClient(ctx.server, restrictedUser);
  });

  afterAll(stopAllServers);

  test('an admin with templates.update edits a template and a GET returns it', async () => {
    const body = { subject: 'Hello {{ user.name }}', html: '<b>{{ url }}</b>', text: '{{ url }}' };

    const me = await admin.get('/admin/users/me');

    expect(me.status).toBe(200);

    await recordLog('info');

    let put: Awaited<ReturnType<typeof admin.put>>;
    let info: string[];
    try {
      put = await admin.put(`/email/templates/${KEY}?locale=en`, { body });
    } finally {
      // Released even when the request throws, so the patched logger never reaches later tests
      info = await releaseLog('info');
    }

    expect(put.status).toBe(200);
    expect(info).toContain(
      `Email template "${KEY}" (en) was saved by admin user ${me.body.data.id}`
    );
    expect(put.body.data).toMatchObject({ key: KEY, locale: 'en', ...body, isDefault: false });
    expect(put.body.data).not.toHaveProperty('id');

    const get = await admin.get(`/email/templates/${KEY}?locale=en`);
    expect(get.status).toBe(200);
    expect(get.body.data).toMatchObject({ ...body, variables: ['user.name', 'url'] });

    const list = await admin.get('/email/templates?prefix=api-test.');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([
      { key: KEY, description: 'API test template', locales: ['en'], customized: true },
      {
        key: SECRET_KEY,
        description: secretDefinition.description,
        locales: ['en'],
        customized: false,
      },
    ]);

    const reset = await admin.delete(`/email/templates/${KEY}?locale=en`);
    expect(reset.status).toBe(200);

    const after = await admin.get(`/email/templates/${KEY}?locale=en`);
    expect(after.body.data).toMatchObject({
      subject: definition.defaults.subject,
      isDefault: true,
    });
  });

  test('an admin without templates.update gets 403', async () => {
    const body = { subject: 's', html: 'h', text: 't' };

    const put = await restricted.put(`/email/templates/${KEY}?locale=en`, { body });
    expect(put.status).toBe(403);

    const del = await restricted.delete(`/email/templates/${KEY}?locale=en`);
    expect(del.status).toBe(403);

    const test = await restricted.post(`/email/templates/${KEY}/test`, { body: {} });
    expect(test.status).toBe(403);

    const get = await restricted.get(`/email/templates/${KEY}`);
    expect(get.status).toBe(403);
  });

  test('POST /email/templates/:key/test sends to the admin with sample data', async () => {
    const res = await admin.post(`/email/templates/${KEY}/test?locale=en`, { body: {} });

    expect(res.status).toBe(200);
    expect(await sent()).toContainEqual(
      expect.objectContaining({
        to: SUPER_ADMIN.email,
        subject: 'Reset for [user.name]',
        html: '<p>[url]</p>',
        text: '[url]',
      })
    );
  });

  test('an unknown key is a 404', async () => {
    const res = await admin.get('/email/templates/api-test.nope');

    expect(res.status).toBe(404);
  });

  describe('hardening', () => {
    const body = { subject: 'Your link', text: '{{ url }}' };

    afterEach(async () => {
      await queryDb(ctx.server, TEMPLATE_UID, 'deleteMany', { where: { key: SECRET_KEY } });
      await resetSent();
    });

    test('refuses a secret variable in an image source and names it', async () => {
      const put = await admin.put(`/email/templates/${SECRET_KEY}?locale=en`, {
        body: { ...body, html: '<p><img src="{{ url }}" alt=""></p>' },
      });

      expect(put.status).toBe(400);
      expect(put.body.error.message).toContain('{{ url }}');

      const stored = await queryDb(ctx.server, TEMPLATE_UID, 'findOne', {
        where: { key: SECRET_KEY },
      });
      expect(stored).toBeNull();
    });

    test('refuses a secret variable in an attribute other than the href of a link', async () => {
      const put = await admin.put(`/email/templates/${SECRET_KEY}?locale=en`, {
        body: { ...body, html: '<a href="https://example.com" title="{{ url }}">Open</a>' },
      });

      expect(put.status).toBe(400);
      expect(put.body.error.message).toContain('{{ url }}');
    });

    test('accepts a secret variable in text and in the href of a link', async () => {
      const html = '<p>{{ url }}</p><a href="{{ url }}">Open</a>';

      const put = await admin.put(`/email/templates/${SECRET_KEY}?locale=en`, {
        body: { ...body, html },
      });

      expect(put.status).toBe(200);
      expect(put.body.data.html).toBe(html);
    });

    test('strips a script element and an event handler when a template is saved', async () => {
      const put = await admin.put(`/email/templates/${KEY}?locale=en`, {
        body: {
          subject: 'Hello',
          html: '<p onclick="steal()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
          text: '{{ url }}',
        },
      });

      expect(put.status).toBe(200);
      expect(put.body.data.html).not.toMatch(/script|onclick|javascript:|alert/i);
      expect(put.body.data.html).toContain('Hi');

      const row = await queryDb<{ html: string }>(ctx.server, TEMPLATE_UID, 'findOne', {
        where: { key: KEY },
      });
      expect(row.html).toBe(put.body.data.html);

      const reset = await admin.delete(`/email/templates/${KEY}?locale=en`);

      expect(reset.status).toBe(200);
    });

    test('sends the registered default when a stored template puts a secret where it could leak', async () => {
      // Written to the table, as a row saved before the checks, or by something other than the route, would be
      await queryDb(ctx.server, TEMPLATE_UID, 'create', {
        data: {
          key: SECRET_KEY,
          locale: 'en',
          subject: 'Stored subject',
          html: '<p><img src="{{ url }}" alt=""></p>',
          text: '{{ url }}',
        },
      });
      await recordLog('warn');

      let warnings: string[] = [];

      try {
        const res = await admin.post(`/email/templates/${SECRET_KEY}/test?locale=en`, {
          body: {},
        });

        expect(res.status).toBe(200);
      } finally {
        warnings = await releaseLog('warn');
      }

      const calls = await sent();

      expect(calls).toHaveLength(1);

      const [mail] = calls as Array<{ subject: string; html: string }>;
      expect(mail.subject).toBe(secretDefinition.defaults.subject);
      expect(mail.html).toContain('<a href=');
      expect(mail.html).not.toContain('<img');
      expect(warnings).toContainEqual(expect.stringContaining(SECRET_KEY));
    });
  });
});
