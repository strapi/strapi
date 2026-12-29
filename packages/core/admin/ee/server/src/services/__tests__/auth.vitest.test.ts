import { describe, test, expect, vi, beforeEach } from 'vitest';
import { errors } from '@strapi/utils';
import { isSsoLocked } from '../../utils/sso-lock';
import authService from '../auth';

vi.mock('../../utils/sso-lock', () => ({ isSsoLocked: vi.fn() }));

const user = {
  id: 1,
  // Valid for another hour
  resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
};

const setup = ({ enrolled }: { enrolled: boolean }) => {
  const updated = { id: 1, email: 'test@strapi.io' };
  const updateById = vi.fn(() => Promise.resolve(updated));
  global.strapi = {
    db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
    admin: {
      services: {
        user: { updateById },
        mfa: {
          isEnabled: () => enrolled,
          isEnrolled: vi.fn(() => Promise.resolve(enrolled)),
          isAccountThrottled: vi.fn(() => Promise.resolve(false)),
        },
      },
    },
    config: { get: (_key: string, defaultValue: unknown) => defaultValue },
    // The audit event a committed reset emits
    eventHub: { emit: vi.fn() },
    log: { error: vi.fn(), warn: vi.fn() },
  } as any;
  return { updateById, updated };
};

describe('EE auth: password reset', () => {
  beforeEach(() => {
    vi.mocked(isSsoLocked).mockReset().mockResolvedValue(false);
  });

  test('resetPassword keeps its develop shape: the updated user', async () => {
    const { updated } = setup({ enrolled: false });

    await expect(
      authService.resetPassword({ resetPasswordToken: '123', password: 'Test1234' })
    ).resolves.toEqual(updated);
  });

  test('resetPasswordWithMfa stages the password of an enrolled account', async () => {
    const { updateById } = setup({ enrolled: true });

    const result = await authService.resetPasswordWithMfa({
      resetPasswordToken: '123',
      password: 'Test1234',
    });

    expect(result.pendingPasswordHash).toMatch(/^\$2[aby]\$/);
    expect(updateById).toHaveBeenCalledWith(user.id, {
      resetPasswordToken: null,
      resetPasswordTokenExpiresAt: null,
    });
  });

  test.each([
    ['resetPassword', authService.resetPassword],
    ['resetPasswordWithMfa', authService.resetPasswordWithMfa],
  ])('%s refuses an account locked to SSO', async (_name, reset) => {
    const { updateById } = setup({ enrolled: false });
    vi.mocked(isSsoLocked).mockResolvedValue(true);

    await expect(reset({ resetPasswordToken: '123', password: 'Test1234' })).rejects.toBeInstanceOf(
      errors.ApplicationError
    );
    expect(updateById).not.toHaveBeenCalled();
  });
});
