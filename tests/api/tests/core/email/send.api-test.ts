import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../helpers';

const validBody = {
  to: 'recipient@example.com',
  subject: 'Hello',
  text: 'Hello world',
};

// The route is a pass-through: every object body reaches the provider unchanged,
// including shapes outside the documented `SendOptions` contract
const passedBodies = [
  ['a text body', validBody],
  ['an html-only body', { to: 'recipient@example.com', subject: 'Hello', html: '<p>Hello</p>' }],
  [
    'recipient arrays',
    {
      ...validBody,
      to: ['first@example.com', 'second@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
    },
  ],
  [
    'non-string provider options',
    {
      ...validBody,
      attachments: [{ filename: 'hello.txt', content: 'Hello world' }],
      headers: { 'X-Custom': 'value' },
    },
  ],
  ['neither `text` nor `html`', { to: 'recipient@example.com', subject: 'Hello' }],
  [
    'a SendGrid-style template-only body',
    {
      to: 'recipient@example.com',
      templateId: 'd-123',
      dynamicTemplateData: { name: 'Ada' },
    },
  ],
  [
    'a nodemailer `raw` body',
    { to: 'recipient@example.com', raw: 'Subject: Hello\r\n\r\nHello world' },
  ],
  [
    'null optional fields',
    { ...validBody, from: null, cc: null, bcc: null, replyTo: null, html: null },
  ],
  ['an address-object `to`', { ...validBody, to: { name: 'Ada', address: 'ada@example.com' } }],
  ['a `replyTo` array', { ...validBody, replyTo: ['first@example.com', 'second@example.com'] }],
  ['a body without `to`', { subject: 'Hello', text: 'Hello world' }],
  ['a numeric `subject`', { ...validBody, subject: 42 }],
  ['an object `text`', { ...validBody, text: { value: 'Hello world' } }],
] as const;

// The client sends the body as JSON text, so each value is the whole payload. The strict JSON
// body parser rejects top-level primitives before the controller; the controller rejects arrays.
const nonObjectBodies = [
  ['an array', [validBody], 'ValidationError'],
  ['a string', 'hello', 'SyntaxError'],
  ['a null', null, 'SyntaxError'],
] as const;

describe('Email - POST /email', () => {
  let ctx: TestApp;
  let fullAccessToken: string;

  const sentOptions = () => runInServer<unknown[]>(ctx.server, 'email-provider', 'calls');

  const routes = [
    ['content API', '/email', () => createContentAPIClient(ctx.server, { token: fullAccessToken })],
    ['admin', '/email', () => createAdminClient(ctx.server, SUPER_ADMIN)],
  ] as const;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'email-send',
      scaffold(app) {
        // Replace the provider so no real email is sent
        scaffoldServerScript(app, path.join(__dirname, 'server/email-provider.js'));
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });
    fullAccessToken = ctx.seeded.apiTokens[0].accessKey;
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await runInServer(ctx.server, 'email-provider', 'reset');
  });

  describe.each(routes)('%s route', (_, url, createRequest) => {
    let rq: Client;

    beforeAll(async () => {
      rq = await createRequest();
    });

    test.each(passedBodies)('sends %s to the provider', async (__, body) => {
      const res = await rq.post(url, { body });

      expect(res.status).toBe(200);
      expect(await sentOptions()).toEqual([body]);
    });

    test.each(nonObjectBodies)('answers 400 for %s body', async (__, body, errorName) => {
      const res = await rq.post(url, { body });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ name: errorName, status: 400 });
      expect(await sentOptions()).toEqual([]);
    });
  });
});
