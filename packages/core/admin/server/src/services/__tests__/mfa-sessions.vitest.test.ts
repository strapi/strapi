import { describe, test, expect, vi } from 'vitest';
import { signOutOtherDevices } from '../mfa-sessions';

/** A `SessionEntry` row, the shape `listSessions` really returns. */
const sessionRow = (sessionId: string, deviceId: string) => ({
  sessionId,
  userId: '7',
  deviceId,
  origin: 'admin',
  childId: null,
  status: 'active' as const,
  expiresAt: new Date(),
});

const buildSessions = (rows: Array<ReturnType<typeof sessionRow>>) => ({
  listSessions: vi.fn(async () => rows),
  invalidateRefreshToken: vi.fn(async () => {}),
});

describe('signOutOtherDevices', () => {
  test('signs out every other device, by device, and keeps the caller one', async () => {
    const sessions = buildSessions([
      sessionRow('current-session', 'device-current'),
      sessionRow('other-session-1', 'device-1'),
      sessionRow('other-session-2', 'device-2'),
    ]);

    await signOutOtherDevices(sessions, '7', 'current-session');

    expect(sessions.listSessions).toHaveBeenCalledWith('7');
    // One call per other device, never per session row, and each one carries a deviceId
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledTimes(2);
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-1');
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-2');
    // The caller's device survives, and nothing is done "for everyone" (a call with no deviceId)
    expect(sessions.invalidateRefreshToken).not.toHaveBeenCalledWith('7', 'device-current');
    expect(sessions.invalidateRefreshToken).not.toHaveBeenCalledWith('7');
  });

  test('two other sessions sharing one device are signed out with a single call', async () => {
    const sessions = buildSessions([
      sessionRow('current-session', 'device-current'),
      sessionRow('other-session-1', 'device-shared'),
      sessionRow('other-session-2', 'device-shared'),
    ]);

    await signOutOtherDevices(sessions, '7', 'current-session');

    expect(sessions.invalidateRefreshToken).toHaveBeenCalledTimes(1);
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7', 'device-shared');
  });

  test('with no caller session it fails closed and signs every device out', async () => {
    const sessions = buildSessions([sessionRow('other-session', 'device-1')]);

    await signOutOtherDevices(sessions, '7');

    expect(sessions.listSessions).not.toHaveBeenCalled();
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7');
  });

  test('a caller session no longer listed signs every device out rather than guess', async () => {
    const sessions = buildSessions([sessionRow('some-other-session', 'device-1')]);

    await signOutOtherDevices(sessions, '7', 'stale-session');

    expect(sessions.listSessions).toHaveBeenCalledWith('7');
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledTimes(1);
    expect(sessions.invalidateRefreshToken).toHaveBeenCalledWith('7');
  });

  test('a failed sign-out rejects, so the caller can roll its change back', async () => {
    const sessions = buildSessions([
      sessionRow('current-session', 'device-current'),
      sessionRow('other-session', 'device-1'),
    ]);
    sessions.invalidateRefreshToken.mockRejectedValue(new Error('session store down'));

    await expect(signOutOtherDevices(sessions, '7', 'current-session')).rejects.toThrow(
      'session store down'
    );
  });
});
