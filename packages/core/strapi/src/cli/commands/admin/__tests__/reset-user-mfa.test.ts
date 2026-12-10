import inquirer from 'inquirer';
import { action as resetUserMfaCommand } from '../reset-user-mfa';

const load = jest.fn(() => mock) as any;
const findOneByEmail = jest.fn();
const resetUser = jest.fn();
const settlePendingNotices = jest.fn();
const invalidateRefreshToken = jest.fn();
const sessionManager = jest.fn(() => ({ invalidateRefreshToken }));

// The command delegates the whole reset (disable, evict sessions, record, notify) to the
// service, which is the same method `POST /mfa/users/:id/reset` calls. What is left for this
// suite to prove is the command's own job: resolve the email, delegate once, and not exit before
// the background notification settles. The orchestration itself is covered in the admin service's
// own tests.
const mfaServiceInstance = {
  resetUser,
  settlePendingNotices,
};

// The raw, uninstantiated factory, exactly as `services/index.ts` registers it. A command reading
// `app.admin.services.mfa.<method>` would call the method on this function, not on the service.
const mfaFactory = jest.fn(() => mfaServiceInstance);

const admin = {
  services: {
    mfa: mfaFactory,
    user: { findOneByEmail },
  },
};

// `Strapi.service(uid)`'s behaviour, the only way a command may reach the service.
const service = jest.fn((uid: string) => (uid === 'admin::mfa' ? mfaServiceInstance : undefined));

// The `unstableAdminMfa` future flag, on unless a test turns it off
const isFeatureEnabled = jest.fn<boolean, [string]>(() => true);

const mock = {
  load,
  features: { future: { isEnabled: isFeatureEnabled } },
  admin,
  sessionManager,
  service,
};

jest.mock('@strapi/core', () => {
  const createStrapi: any = jest.fn(() => mock);
  const compileStrapi = jest.fn();

  return { createStrapi, compileStrapi };
});

describe('admin:reset-user-mfa command', () => {
  const originalIsTTY = process.stdin.isTTY;

  beforeEach(() => {
    load.mockClear();
    findOneByEmail.mockClear();
    resetUser.mockClear();
    settlePendingNotices.mockClear();
    invalidateRefreshToken.mockClear();
    sessionManager.mockClear();
    mfaFactory.mockClear();
    service.mockClear();
    isFeatureEnabled.mockClear();
  });

  afterEach(() => {
    process.stdin.isTTY = originalIsTTY;
  });

  test('looks the email up through the user service, which matches any case', async () => {
    findOneByEmail.mockResolvedValue({ id: 1, email: 'kai@doe.com' });
    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

    await resetUserMfaCommand({ email: 'Kai@Doe.com' });

    expect(findOneByEmail).toHaveBeenCalledWith('Kai@Doe.com');

    mockExit.mockRestore();
    consoleLog.mockRestore();
  });

  test('clears enrolment for the given email', async () => {
    const email = 'kai@doe.com';
    findOneByEmail.mockResolvedValue({ id: 1, email });

    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

    await resetUserMfaCommand({ email });

    expect(load).toHaveBeenCalled();
    expect(findOneByEmail).toHaveBeenCalledWith(email);
    expect(service).toHaveBeenCalledWith('admin::mfa');
    expect(mfaFactory).not.toHaveBeenCalled();
    expect(resetUser).toHaveBeenCalledWith('1', { via: 'cli' });
    expect(mockExit).toHaveBeenCalledWith(0);
    expect(consoleLog).toHaveBeenCalled();

    mockExit.mockRestore();
    consoleLog.mockRestore();
  });

  // `resetUser` sends the notice in the background. Calling `process.exit(0)` straight after it
  // tears the process down before the email settles, so the reset mail silently never sends.
  // Exit must wait for the pending notices.
  test('waits for pending notices before exiting, so the reset email cannot be dropped by an early exit', async () => {
    const email = 'kai@doe.com';
    findOneByEmail.mockResolvedValue({ id: 1, email });

    resetUser.mockResolvedValue(undefined);
    let releaseReset: (() => void) | undefined;
    settlePendingNotices.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseReset = resolve;
        })
    );

    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

    const run = resetUserMfaCommand({ email });

    // Drains every pending microtask (the chain of already-resolved awaits ahead of `resetUser`
    // in the command) without waiting on its own still-unresolved promise: a macrotask boundary
    // (`setImmediate`) only runs once the microtask queue is empty, and the only thing keeping it
    // non-empty here is that promise.
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    // The notices have not settled yet -- `process.exit` must not have run before they do.
    expect(resetUser).toHaveBeenCalledWith('1', { via: 'cli' });
    expect(settlePendingNotices).toHaveBeenCalled();
    expect(mockExit).not.toHaveBeenCalled();

    releaseReset!();
    await run;

    expect(mockExit).toHaveBeenCalledWith(0);
    // Direct ordering evidence, not just "eventually both happened".
    expect(settlePendingNotices.mock.invocationCallOrder[0]).toBeLessThan(
      mockExit.mock.invocationCallOrder[0]
    );

    mockExit.mockRestore();
    consoleLog.mockRestore();
    resetUser.mockReset();
    settlePendingNotices.mockReset();
  });

  test('exits non-zero when the email is unknown', async () => {
    const email = 'unknown@doe.com';
    findOneByEmail.mockResolvedValue(null);

    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(resetUserMfaCommand({ email })).rejects.toEqual(new Error('exit'));

    expect(consoleError).toHaveBeenCalledWith(`No admin user found for ${email}`);
    expect(mockExit).toHaveBeenCalledWith(1);
    expect(service).not.toHaveBeenCalled();
    expect(resetUser).not.toHaveBeenCalled();

    mockExit.mockRestore();
    consoleError.mockRestore();
  });

  test('requires confirmation when run interactively', async () => {
    process.stdin.isTTY = true;
    const email = 'kai@doe.com';

    const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
      email,
      confirm: false,
    });

    // Throw so the code will stop executing, same as declining the prompt does in production
    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });

    await expect(resetUserMfaCommand()).rejects.toEqual(new Error('exit'));

    expect(mockInquiry).toHaveBeenLastCalledWith([
      expect.objectContaining({
        message: expect.any(String),
        name: 'email',
        type: 'input',
      }),
      expect.objectContaining({
        message: "Do you really want to reset this user's two-factor authentication?",
        name: 'confirm',
        type: 'confirm',
      }),
    ]);
    expect(mockExit).toHaveBeenCalledWith(0);
    expect(load).not.toHaveBeenCalled();
    expect(service).not.toHaveBeenCalled();
    expect(resetUser).not.toHaveBeenCalled();

    mockInquiry.mockRestore();
    mockExit.mockRestore();
  });

  // The command is registered whatever the flag, because commander registers it before the
  // configuration can be read: it refuses at run time instead, before reading any model.
  test('exits non-zero without touching anything when the future flag is off', async () => {
    isFeatureEnabled.mockReturnValueOnce(false);
    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(resetUserMfaCommand({ email: 'kai@doe.com' })).rejects.toEqual(new Error('exit'));

    expect(isFeatureEnabled).toHaveBeenCalledWith('unstableAdminMfa');
    expect(consoleError).toHaveBeenCalledWith(
      'Two-factor authentication is not enabled (future flag `unstableAdminMfa`).'
    );
    expect(mockExit).toHaveBeenCalledWith(1);
    expect(findOneByEmail).not.toHaveBeenCalled();
    expect(service).not.toHaveBeenCalled();
    expect(resetUser).not.toHaveBeenCalled();

    mockExit.mockRestore();
    consoleError.mockRestore();
  });
});
