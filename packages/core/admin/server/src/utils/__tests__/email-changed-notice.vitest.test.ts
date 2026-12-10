import { describe, test, expect, vi } from 'vitest';

import { sendEmailChangedNotice, settlePendingEmailChangedNotices } from '../email-changed-notice';

const setup = (sendTemplatedEmail: () => Promise<unknown>, logError = vi.fn()) => {
  global.strapi = {
    plugins: { email: { services: { email: { sendTemplatedEmail } } } },
    config: { get: vi.fn(() => 'admin@example.com') },
    log: { error: logError },
  } as any;
  return { logError };
};

describe('sendEmailChangedNotice', () => {
  test('sends the notice to the previous address', async () => {
    const sendTemplatedEmail = vi.fn(() => Promise.resolve());
    setup(sendTemplatedEmail);

    sendEmailChangedNotice({ email: 'old@example.com', firstname: 'Kai' }, 'new@example.com');
    await settlePendingEmailChangedNotices();

    expect(sendTemplatedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'old@example.com' }),
      expect.anything(),
      expect.objectContaining({ newEmail: 'new@example.com' })
    );
  });

  test('sends nothing for a user with no stored email', async () => {
    const sendTemplatedEmail = vi.fn(() => Promise.resolve());
    setup(sendTemplatedEmail);

    sendEmailChangedNotice({ email: '', firstname: 'Kai' }, 'new@example.com');
    await settlePendingEmailChangedNotices();

    expect(sendTemplatedEmail).not.toHaveBeenCalled();
  });

  test('logs a failed send and never rejects, even once the logger is gone', async () => {
    const { logError } = setup(
      () => Promise.reject(new Error('no provider')),
      vi.fn(() => {
        throw new Error('logger destroyed');
      })
    );

    sendEmailChangedNotice({ email: 'old@example.com', firstname: 'Kai' }, 'new@example.com');
    await expect(settlePendingEmailChangedNotices()).resolves.toBeUndefined();

    expect(logError).toHaveBeenCalledWith(
      'Failed to send the email change notification',
      expect.any(Error)
    );
  });

  test('settling waits for an in-flight send', async () => {
    let release: (() => void) | undefined;
    const sendTemplatedEmail = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    setup(sendTemplatedEmail);

    sendEmailChangedNotice({ email: 'old@example.com', firstname: 'Kai' }, 'new@example.com');
    let settled = false;
    const settling = settlePendingEmailChangedNotices().then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(sendTemplatedEmail).toHaveBeenCalled());
    expect(settled).toBe(false);

    release!();
    await settling;
    expect(settled).toBe(true);
  });

  test('settling gives up after its timeout', async () => {
    setup(() => new Promise(() => {}));

    sendEmailChangedNotice({ email: 'old@example.com', firstname: 'Kai' }, 'new@example.com');

    await expect(settlePendingEmailChangedNotices({ timeoutMs: 10 })).resolves.toBeUndefined();
  });
});
