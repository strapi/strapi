import { describe, test, expect, vi } from 'vitest';
import type { Modules } from '@strapi/types';
import { signOutOtherLogins } from '../mfa-sessions';

/** What `findSession` returns: the row with its login family resolved. */
const sessionRow = (
  sessionId: string,
  familyId: string,
  userId = '7'
): Modules.SessionManager.SessionEntry & { familyId: string } => ({
  sessionId,
  familyId,
  userId,
  deviceId: 'client-chosen-device',
  origin: 'admin',
  childId: null,
  status: 'active',
  expiresAt: new Date(),
});

const buildSessions = (rows: Array<ReturnType<typeof sessionRow>>) => ({
  findSession: vi.fn(
    async (sessionId: string) => rows.find((r) => r.sessionId === sessionId) ?? null
  ),
  invalidateOtherFamilies: vi.fn(async () => {}),
  invalidateRefreshToken: vi.fn(async () => {}),
});

describe('signOutOtherLogins', () => {
  test('keeps the login family of the caller session and signs every other login out', async () => {
    const sessions = buildSessions([sessionRow('current-session', 'family-current')]);

    await signOutOtherLogins(sessions, '7', 'current-session');

    expect(sessions.findSession).toHaveBeenCalledWith('current-session');
    expect(sessions.invalidateOtherFamilies).toHaveBeenCalledTimes(1);
    expect(sessions.invalidateOtherFamilies).toHaveBeenCalledWith('7', 'family-current');
    expect(sessions.invalidateRefreshToken).not.toHaveBeenCalled();
  });

  test('a rotated caller row still keeps its family', async () => {
    const rotated = { ...sessionRow('old-session', 'family-current'), status: 'rotated' as const };
    const sessions = buildSessions([rotated]);

    await signOutOtherLogins(sessions, '7', 'old-session');

    expect(sessions.invalidateOtherFamilies).toHaveBeenCalledWith('7', 'family-current');
  });

  test('with no caller session it fails closed and signs every login out', async () => {
    const sessions = buildSessions([]);

    await signOutOtherLogins(sessions, '7');

    expect(sessions.findSession).not.toHaveBeenCalled();
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7');
    expect(sessions.invalidateOtherFamilies).not.toHaveBeenCalled();
  });

  test('a caller session that is gone signs every login out rather than guess', async () => {
    const sessions = buildSessions([]);

    await signOutOtherLogins(sessions, '7', 'stale-session');

    expect(sessions.invalidateRefreshToken).toHaveBeenCalledTimes(1);
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7');
    expect(sessions.invalidateOtherFamilies).not.toHaveBeenCalled();
  });

  test("another user's session is never kept", async () => {
    const sessions = buildSessions([sessionRow('foreign-session', 'family-foreign', '8')]);

    await signOutOtherLogins(sessions, '7', 'foreign-session');

    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7');
    expect(sessions.invalidateOtherFamilies).not.toHaveBeenCalled();
  });

  test('a failed sign-out rejects, so the caller can roll its change back', async () => {
    const sessions = buildSessions([sessionRow('current-session', 'family-current')]);
    sessions.invalidateOtherFamilies.mockRejectedValue(new Error('session store down'));

    await expect(signOutOtherLogins(sessions, '7', 'current-session')).rejects.toThrow(
      'session store down'
    );
  });
});
