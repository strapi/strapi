import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { persistTablesWithPrefix } from '../../../../ee/server/src/services/persist-tables';
import mfaFeature from '..';
import { warnIfCorsBlocksReauthHeader } from '../cors-check';

vi.mock('../../../../ee/server/src/services/persist-tables', () => ({
  persistTablesWithPrefix: vi.fn(() => Promise.resolve()),
}));

const DEFAULT_MIDDLEWARES = [
  'strapi::logger',
  'strapi::errors',
  'strapi::security',
  'strapi::cors',
  'strapi::poweredBy',
  'strapi::query',
  'strapi::body',
  'strapi::session',
  'strapi::favicon',
  'strapi::public',
];

const withCors = (config: Record<string, unknown>) =>
  DEFAULT_MIDDLEWARES.map((entry) => (entry === 'strapi::cors' ? { name: entry, config } : entry));

const createStrapi = ({
  middlewares,
  flagOn = true,
}: {
  middlewares: unknown;
  flagOn?: boolean;
}) => {
  const warn = vi.fn();
  const mfa = { isEnabled: vi.fn(() => false), bootstrap: vi.fn(() => Promise.resolve()) };
  const strapi = {
    config: { get: vi.fn((key: string) => (key === 'middlewares' ? middlewares : undefined)) },
    log: { warn },
    features: {
      future: { isEnabled: vi.fn((name: string) => name === 'unstableAdminMfa' && flagOn) },
    },
    get: vi.fn(() => ({ add: vi.fn() })),
    service: vi.fn((uid: string) => {
      if (uid === 'admin::mfa') return mfa;
      throw new Error(`Unexpected service ${uid}`);
    }),
    db: { lifecycles: { subscribe: vi.fn() } },
    // Read by the global `strapi` setter of the vitest setup
    plugins: {},
    apis: {},
    admin: { services: { mfa } },
  };

  return { strapi: strapi as any, warn };
};

describe('CORS check for the step-up header', () => {
  test.each([
    ['no middlewares config (the default list)', undefined],
    ['the default middlewares list', DEFAULT_MIDDLEWARES],
    ['a strapi::cors entry with no headers', withCors({ origin: ['https://admin.example.com'] })],
    ['a list that names the header', withCors({ headers: ['Content-Type', 'X-Strapi-Reauth'] })],
    [
      'a list that names it in another case',
      withCors({ headers: ['content-type', 'x-strapi-reauth'] }),
    ],
    [
      'a comma-separated string that names it',
      withCors({ headers: 'Content-Type, X-Strapi-Reauth' }),
    ],
    ["a list with '*'", withCors({ headers: ['*'] })],
    ["the string '*'", withCors({ headers: '*' })],
  ])('does not warn for %s', (_label, middlewares) => {
    const { strapi, warn } = createStrapi({ middlewares });

    warnIfCorsBlocksReauthHeader(strapi);

    expect(warn).not.toHaveBeenCalled();
  });

  test.each([
    ['a list without it', withCors({ headers: ['Content-Type', 'Authorization'] })],
    ['a comma-separated string without it', withCors({ headers: 'Content-Type,Authorization' })],
    ['an empty list', withCors({ headers: [] })],
  ])('warns once, naming the header and where to add it, for %s', (_label, middlewares) => {
    const { strapi, warn } = createStrapi({ middlewares });

    warnIfCorsBlocksReauthHeader(strapi);

    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0];
    expect(message).toContain('"X-Strapi-Reauth"');
    expect(message).toContain('"strapi::cors"');
    expect(message).toContain('config/middlewares');
    expect(message).toContain('"headers"');
  });

  describe('from the feature bootstrap', () => {
    beforeEach(() => {
      vi.mocked(persistTablesWithPrefix).mockClear();
    });

    afterEach(() => {
      // @ts-expect-error - test cleanup
      delete global.strapi;
    });

    test('warns with the flag on and a custom list without the header', async () => {
      const { strapi, warn } = createStrapi({
        middlewares: withCors({ headers: ['Content-Type'] }),
      });
      global.strapi = strapi;

      await mfaFeature.bootstrap({ strapi });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('X-Strapi-Reauth');
    });

    test('says nothing with the flag on and the default config', async () => {
      const { strapi, warn } = createStrapi({ middlewares: DEFAULT_MIDDLEWARES });
      global.strapi = strapi;

      await mfaFeature.bootstrap({ strapi });

      expect(warn).not.toHaveBeenCalled();
    });

    test('says nothing with the flag off, whatever the list', async () => {
      const { strapi, warn } = createStrapi({
        middlewares: withCors({ headers: ['Content-Type'] }),
        flagOn: false,
      });
      global.strapi = strapi;

      await mfaFeature.bootstrap({ strapi });

      expect(warn).not.toHaveBeenCalled();
      expect(strapi.config.get).not.toHaveBeenCalledWith('middlewares');
    });
  });
});
