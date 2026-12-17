import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

const userUID: UID.ContentType = 'admin::user';

let ctx: TestApp;
let rq: Client;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'register-admin-first-user',
    seed: {},
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/register-admin-first-user.js'));
    },
  });
  rq = createClient(ctx.server);
});

afterAll(stopAllServers);

describe('First admin registration', () => {
  beforeAll(async () => {
    const res = await rq.post('/api/tests/rate-limit', { body: { enabled: true } });
    expect(res.status).toBe(200);
  });

  test('applies the default admin rate limit to repeated registration attempts', async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        rq.post('/admin/register-admin', {
          body: {
            email: 'attacker@example.com',
            firstname: 'Admin',
            lastname: 'User',
            password: 'short',
          },
        })
      )
    );

    const statusCodes = responses.map((res) => res.status);
    expect(statusCodes.filter((code) => code === 400)).toHaveLength(5);
    expect(statusCodes.filter((code) => code === 429)).toHaveLength(1);

    const rateLimitedResponse = responses.find((res) => res.status === 429);
    expect(rateLimitedResponse?.body.error).toMatchObject({
      name: 'RateLimitError',
      message: 'Too many requests, please try again later.',
    });
  });

  test('allows the first registerer to create the super admin', async () => {
    const firstRegisterer = {
      email: 'first-registerer@example.com',
      firstname: 'Admin',
      lastname: 'User',
      password: 'Attacker1!',
    };

    const res = await rq.post('/admin/register-admin', { body: firstRegisterer });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      token: expect.any(String),
      accessToken: expect.any(String),
      user: {
        email: firstRegisterer.email,
        firstname: firstRegisterer.firstname,
        lastname: firstRegisterer.lastname,
        isActive: true,
      },
    });

    const nextRes = await rq.post('/admin/register-admin', {
      body: {
        email: 'owner@example.com',
        firstname: 'Real',
        lastname: 'Owner',
        password: 'Owner123!',
      },
    });

    expect(nextRes.status).toBe(400);
    expect(nextRes.body.error.message).toBe('You cannot register a new super admin');
  });
});

describe('First admin registration race protection', () => {
  beforeAll(async () => {
    await queryDb(ctx.server, userUID, 'deleteMany', {});
  });

  test('only allows one super admin when concurrent requests observe no existing admin', async () => {
    await runInServer(ctx.server, 'register-admin-first-user', 'delayUserCreates');

    try {
      const responses = await Promise.all([
        rq.post('/admin/register-admin', {
          body: {
            email: 'attacker-a@example.com',
            firstname: 'Admin',
            lastname: 'A',
            password: 'Attacker1!',
          },
        }),
        rq.post('/admin/register-admin', {
          body: {
            email: 'attacker-b@example.com',
            firstname: 'Admin',
            lastname: 'B',
            password: 'Attacker1!',
          },
        }),
      ]);

      expect(responses.map((res) => res.status).sort()).toEqual([200, 400]);

      const adminUsers = await queryDb<Array<{ roles: Array<{ code: string }> }>>(
        ctx.server,
        userUID,
        'findMany',
        {
          where: {
            email: {
              $in: ['attacker-a@example.com', 'attacker-b@example.com'],
            },
          },
          populate: ['roles'],
        }
      );

      expect(adminUsers).toHaveLength(1);
      expect(adminUsers.every((user) => user.roles[0].code === 'strapi-super-admin')).toBe(true);
    } finally {
      await runInServer(ctx.server, 'register-admin-first-user', 'restoreUserCreates');
    }
  });
});
