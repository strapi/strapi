import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

let ctx: TestApp;

const enableOAuthProvider = async (adminRq: Client, provider: string) => {
  const current = await adminRq.get('/users-permissions/providers');
  expect(current.status).toBe(200);
  const { [provider]: settings, ...grant } = current.body;

  const res = await adminRq.put('/users-permissions/providers', {
    body: { providers: { ...grant, [provider]: { ...settings, enabled: true } } },
  });
  expect(res.status).toBe(200);
};

describe('OAuth auth callback', () => {
  beforeAll(async () => {
    ctx = await setupApp({ name: 'up-auth-oauth-callback' });
    const adminRq = await createAdminClient(ctx.server, SUPER_ADMIN);
    await enableOAuthProvider(adminRq, 'cognito');
    await enableOAuthProvider(adminRq, 'google');
  });

  afterAll(stopAllServers);

  test('rejects callback when grant session response is missing', async () => {
    const rqAuth = createClient(ctx.server, { prefix: '/api/auth' });

    const res = await rqAuth.get('/cognito/callback');

    expect(res.status).toBe(400);
    expect(res.body.error.name).toBe('ApplicationError');
    expect(res.body.error.message).toBe(
      'OAuth authentication requires a completed provider session'
    );
  });

  test('rejects callback for other providers without a grant session', async () => {
    const rqAuth = createClient(ctx.server, { prefix: '/api/auth' });

    const res = await rqAuth.get('/google/callback');

    expect(res.status).toBe(400);
    expect(res.body.error.name).toBe('ApplicationError');
    expect(res.body.error.message).toBe(
      'OAuth authentication requires a completed provider session'
    );
  });
});
