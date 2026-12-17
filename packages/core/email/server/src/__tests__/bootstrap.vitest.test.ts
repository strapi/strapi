import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { bootstrap } from '../bootstrap';

vi.mock('@strapi/provider-email-sendmail', () => ({
  init() {
    return { send: vi.fn() };
  },
}));

const createStrapiMock = (provider = 'sendmail') => {
  const warn = vi.fn();
  const registerMany = vi.fn().mockResolvedValue(undefined);
  const emailPlugin = { provider: undefined as unknown };

  const strapi = {
    config: {
      get: vi.fn().mockReturnValue({
        provider,
        providerOptions: {},
        settings: { defaultFrom: 'Strapi <no-reply@strapi.io>' },
      }),
    },
    log: { warn },
    db: { lifecycles: { subscribe: vi.fn() }, query: vi.fn() },
    plugin: vi.fn((name: string) => {
      if (name === 'email') {
        return emailPlugin;
      }
      return {};
    }),
    service: vi.fn(() => ({
      actionProvider: { registerMany },
    })),
  } as unknown as Core.Strapi;

  return { strapi, warn, registerMany, emailPlugin };
};

describe('Email plugin bootstrap', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it.each([
    ['development', true],
    ['test', false],
    ['production', false],
  ])('logs sendmail migration guidance when NODE_ENV is %s: %s', async (nodeEnv, shouldWarn) => {
    process.env.NODE_ENV = nodeEnv;
    const { strapi, warn } = createStrapiMock();

    await bootstrap({ strapi });

    if (shouldWarn) {
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[email]: The "sendmail" email provider is still supported')
      );
    } else {
      expect(warn).not.toHaveBeenCalled();
    }
  });

  it('does not log sendmail migration guidance for other providers in development', async () => {
    process.env.NODE_ENV = 'development';
    const { strapi, warn } = createStrapiMock('nodemailer');

    await bootstrap({ strapi });

    expect(warn).not.toHaveBeenCalled();
  });

  it('always registers the template permissions, so roles keep the grants they hold', async () => {
    // No template is registered: the permissions still exist, or the admin would delete the stored
    // grants of every role on this boot
    const { strapi, registerMany } = createStrapiMock();

    await bootstrap({ strapi });

    const uids = registerMany.mock.calls.flatMap(([actions]) =>
      actions.map(({ uid }: { uid: string }) => uid)
    );

    expect(uids).toEqual(['settings.read', 'templates.read', 'templates.update']);
  });
});
