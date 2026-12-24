import type { Core } from '@strapi/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import plugin from '../index';

const { fullRegister, registerCheckMode, isCheckMode, assertNoUsersPermissions } = vi.hoisted(
  () => ({
    assertNoUsersPermissions: vi.fn(),
    fullRegister: vi.fn(async () => {}),
    registerCheckMode: vi.fn(),
    isCheckMode: vi.fn(),
  })
);

vi.mock('../register', () => ({ default: fullRegister }));
vi.mock('../boot-checks', () => ({ assertNoUsersPermissions }));
vi.mock('../migration/check-mode', () => ({
  registerCheckMode,
  bootstrapCheckMode: vi.fn(),
}));
vi.mock('../migration/config', () => ({ isCheckMode }));

describe('which register runs', () => {
  const strapi = {} as Core.Strapi;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs the full register, which opts in to the GraphQL changes, outside check mode', async () => {
    isCheckMode.mockReturnValue(false);

    await plugin.register({ strapi });

    expect(fullRegister).toHaveBeenCalledWith({ strapi });
    expect(registerCheckMode).not.toHaveBeenCalled();
  });

  it('keeps the plugin dormant in check mode: the full register, and its GraphQL opt-in, do not run', async () => {
    isCheckMode.mockReturnValue(true);

    await plugin.register({ strapi });

    expect(registerCheckMode).toHaveBeenCalledWith(strapi);
    expect(fullRegister).not.toHaveBeenCalled();
  });

  it('starts with users-permissions enabled in check mode: the check that refuses both never runs', async () => {
    isCheckMode.mockReturnValue(true);

    const both = { plugin: (name: string) => ({ name }) } as unknown as Core.Strapi;

    await expect(plugin.register({ strapi: both })).resolves.toBeUndefined();
    expect(assertNoUsersPermissions).not.toHaveBeenCalled();
  });
});
