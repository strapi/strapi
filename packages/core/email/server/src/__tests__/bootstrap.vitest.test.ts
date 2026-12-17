import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { bootstrap } from '../bootstrap';

vi.mock('@strapi/provider-email-sendmail', () => ({
  init() {
    return { send: vi.fn() };
  },
}));

const createStrapiMock = (provider = 'sendmail', hasTemplate = false) => {
  let registered = hasTemplate;
  const warn = vi.fn();
  const registerMany = vi.fn().mockResolvedValue(undefined);
  // The templates service: `whenRegistered` keeps its callback until a template is registered
  let pending: (() => void) | undefined;
  const templates = {
    has: () => registered,
    whenRegistered(callback: () => void) {
      if (registered) {
        callback();
      } else {
        pending = callback;
      }
    },
  };
  const registerTemplate = () => {
    registered = true;
    pending?.();
  };
  const emailPlugin = { provider: undefined as unknown, service: () => templates };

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

  return { strapi, warn, registerMany, emailPlugin, registerTemplate };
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

  describe('permissions', () => {
    const uidsOf = (registerMany: ReturnType<typeof vi.fn>) =>
      registerMany.mock.calls.flatMap(([actions]) =>
        actions.map(({ uid }: { uid: string }) => uid)
      );

    it('registers no template permissions, so no Templates link, when no template is registered', async () => {
      const { strapi, registerMany } = createStrapiMock();

      await bootstrap({ strapi });

      expect(uidsOf(registerMany)).toEqual(['settings.read']);
    });

    it('registers the template permissions when a template is registered', async () => {
      const { strapi, registerMany } = createStrapiMock('sendmail', true);

      await bootstrap({ strapi });

      expect(uidsOf(registerMany)).toEqual(['settings.read', 'templates.read', 'templates.update']);
    });

    it('registers them when a plugin registers its first template after this bootstrap', async () => {
      const { strapi, registerMany, registerTemplate } = createStrapiMock();

      await bootstrap({ strapi });
      registerTemplate();

      expect(uidsOf(registerMany)).toEqual(['settings.read', 'templates.read', 'templates.update']);
    });
  });
});
