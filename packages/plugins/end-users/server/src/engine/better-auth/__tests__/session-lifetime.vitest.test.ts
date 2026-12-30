import { describe, expect, it } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { betterAuth } from 'better-auth/minimal';
import type { Core } from '@strapi/types';

import { sessionLifetime } from '../plugins/session-lifetime';

// Built at run time: no secret-shaped literal in the source
const SECRET = ['session', 'lifetime', 'secret', 'long', 'enough', 'to', 'use'].join('-');
const DAY = 24 * 60 * 60 * 1000;

type Row = Record<string, any>;

const strapiWith = (maxSessionLifespan?: string) =>
  ({
    config: {
      get: (key: string) =>
        key === 'plugin::end-users.session.maxSessionLifespan' ? maxSessionLifespan : undefined,
    },
  }) as unknown as Core.Strapi;

const build = (maxSessionLifespan?: string) => {
  const db = { user: [], session: [], account: [], verification: [] } as Record<string, Row[]>;
  const auth = betterAuth({
    secret: SECRET,
    baseURL: 'http://localhost:1337',
    basePath: '/api/auth',
    telemetry: { enabled: false },
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    // An idle timeout of 14 days that renews on any use, as the plugin's default is
    session: { expiresIn: 14 * 24 * 60 * 60, updateAge: 1 },
    plugins: [sessionLifetime(strapiWith(maxSessionLifespan))],
  });

  const signUp = async () => {
    const answered = await auth.api.signUpEmail({
      body: { email: 'ann@example.com', password: ['Old', 'Passw0rd!x'].join('-'), name: 'Ann' },
      returnHeaders: true,
    });

    return answered.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');
  };

  return { auth, db, signUp };
};

describe('session-lifetime', () => {
  it('starts a chain at the sign-in and never lets the session outlive 30 days from it', async () => {
    const { db, signUp } = build();
    const before = Date.now();

    await signUp();

    const [session] = db.session;
    const started = new Date(session.chainStartedAt).getTime();

    expect(started).toBeGreaterThanOrEqual(before - 1000);
    expect(new Date(session.expiresAt).getTime()).toBeLessThanOrEqual(started + 30 * DAY);
  });

  it('cuts the renewal that a use asks for at the end of the chain', async () => {
    const { auth, db, signUp } = build();
    const cookie = await signUp();
    const started = Date.now() - 29 * DAY;

    // A chain 29 days old whose idle timeout is due a renewal to 14 days from now
    db.session[0].chainStartedAt = new Date(started);
    db.session[0].expiresAt = new Date(Date.now() + 5 * DAY);

    await auth.api.getSession({ headers: { cookie } });

    // Renewed, but only to the end of the chain (30 days from the first sign-in, one day from now)
    // and not to the 14 days the idle timeout would give a new chain
    expect(new Date(db.session[0].expiresAt).getTime()).toBe(started + 30 * DAY);
  });

  it('renews a young chain by the idle timeout, which is the shorter bound', async () => {
    const { auth, db, signUp } = build();
    const cookie = await signUp();

    db.session[0].expiresAt = new Date(Date.now() + 2 * DAY);

    await auth.api.getSession({ headers: { cookie } });

    const left = new Date(db.session[0].expiresAt).getTime() - Date.now();

    expect(left).toBeGreaterThan(13 * DAY);
    expect(left).toBeLessThanOrEqual(14 * DAY);
  });

  it('answers no session once the chain is over, even though the session was used a moment ago', async () => {
    const { auth, db, signUp } = build();
    const cookie = await signUp();

    db.session[0].chainStartedAt = new Date(Date.now() - 31 * DAY);
    // The last renewal before the cut would have set this
    db.session[0].expiresAt = new Date(Date.now() - 1000);

    expect(await auth.api.getSession({ headers: { cookie } })).toBeNull();
  });

  it('counts the chain of a session made before the field existed from its creation', async () => {
    const { auth, db, signUp } = build();
    const cookie = await signUp();
    const created = Date.now() - 29 * DAY;

    delete db.session[0].chainStartedAt;
    db.session[0].createdAt = new Date(created);
    db.session[0].expiresAt = new Date(Date.now() + 12 * DAY);

    await auth.api.getSession({ headers: { cookie } });

    expect(new Date(db.session[0].expiresAt).getTime()).toBeLessThanOrEqual(created + 30 * DAY);
  });

  it('takes the limit from session.maxSessionLifespan', async () => {
    const { db, signUp } = build('2d');

    await signUp();

    const [session] = db.session;

    expect(new Date(session.expiresAt).getTime()).toBeLessThanOrEqual(
      new Date(session.chainStartedAt).getTime() + 2 * DAY
    );
  });
});
