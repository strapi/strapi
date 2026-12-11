import { describe, test, expect, beforeEach, vi } from 'vitest';
import type { Core } from '@strapi/types';
import { homepageService } from '../homepage';

const createMockAdminStore = (initialValue?: any) => {
  let storedValue = initialValue;
  return {
    get: vi.fn(async () => {
      return storedValue;
    }),
    set: vi.fn(async ({ value }: { value: any }) => {
      storedValue = value;
    }),
  };
};

const updatedAt = '2026-01-01T00:00:00.000Z';
const invalidStoredLayouts: Record<string, unknown> = {
  'an unknown key': { version: 1, widgets: [{ uid: 'a', width: 6 }], updatedAt, extra: true },
  'a width that is not allowed': { version: 1, widgets: [{ uid: 'a', width: 3 }], updatedAt },
  'an invalid updatedAt': { version: 1, widgets: [{ uid: 'a', width: 6 }], updatedAt: 'today' },
  'no version': { widgets: [{ uid: 'a', width: 6 }], updatedAt },
};

type I18nMock = { locales: Array<{ code: string; name: string }> } | undefined;

const createKeyStatisticsStrapi = (i18n: I18nMock) => {
  const count = vi.fn(async () => 0);

  // getService resolves admin services from the global strapi (see unit-test-utils/jest-setup.js)
  global.strapi = {
    admin: {
      services: {
        'api-token-admin': { countAll: vi.fn(async () => 2) },
        user: { count: vi.fn(async () => 1) },
      },
    },
    plugins: {},
  } as unknown as Core.Strapi;

  return {
    store: () => createMockAdminStore(undefined),
    contentTypes: {},
    components: {},
    db: { query: () => ({ count }) },
    localization: {
      isEnabled: () => i18n !== undefined,
      getLocales: async () => i18n?.locales ?? [],
    },
  } as unknown as Core.Strapi;
};

describe('homepageService', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useRealTimers();
  });

  describe('getKeyStatistics', () => {
    test('returns null locales when i18n is not installed', async () => {
      const mockStrapi = createKeyStatisticsStrapi(undefined);

      const result = await homepageService({ strapi: mockStrapi }).getKeyStatistics();

      expect(result).toEqual({
        assets: 0,
        contentTypes: 0,
        components: 0,
        locales: null,
        admins: 1,
        webhooks: 0,
        apiTokens: 2,
      });
    });

    test('returns the locale count when i18n is installed', async () => {
      const mockStrapi = createKeyStatisticsStrapi({
        locales: [
          { code: 'en', name: 'English (en)' },
          { code: 'fr', name: 'French (fr)' },
        ],
      });

      const result = await homepageService({ strapi: mockStrapi }).getKeyStatistics();

      expect(result.locales).toBe(2);
    });

    test('returns 0 locales when i18n is installed without locales', async () => {
      const mockStrapi = createKeyStatisticsStrapi({ locales: [] });

      const result = await homepageService({ strapi: mockStrapi }).getKeyStatistics();

      expect(result.locales).toBe(0);
    });
  });

  describe('getHomepageLayout', () => {
    test('returns null when nothing stored', async () => {
      const mockStore = createMockAdminStore(undefined);
      const mockStrapi = {
        store: () => mockStore,
      } as unknown as Core.Strapi;

      const service = homepageService({ strapi: mockStrapi });
      const result = await service.getHomepageLayout(42);

      expect(result).toBeNull();
      expect(mockStore.get).toHaveBeenCalledWith({ key: 'homepage-layout:42' });
    });

    test('returns parsed layout when stored value exists', async () => {
      const stored = {
        version: 1,
        widgets: [
          { uid: 'w-1', width: 6 },
          { uid: 'w-2', width: 12 },
        ],
        updatedAt: new Date().toISOString(),
      };
      const mockStore = createMockAdminStore(stored);
      const mockStrapi = {
        store: () => mockStore,
      } as unknown as Core.Strapi;

      const service = homepageService({ strapi: mockStrapi });
      const result = await service.getHomepageLayout(7);

      expect(result).toEqual(stored);
      expect(mockStore.get).toHaveBeenCalledWith({ key: 'homepage-layout:7' });
    });

    test('returns a stored layout saved without updatedAt, stamped with the current time', async () => {
      const stored = {
        version: 1,
        widgets: [
          { uid: 'w-1', width: 6 },
          { uid: 'w-2', width: 12 },
        ],
      };
      const mockStore = createMockAdminStore(stored);
      const mockStrapi = {
        store: () => mockStore,
      } as unknown as Core.Strapi;

      const result = await homepageService({ strapi: mockStrapi }).getHomepageLayout(7);

      expect(result?.version).toBe(1);
      expect(result?.widgets).toEqual(stored.widgets);
      expect(Number.isNaN(Date.parse(result?.updatedAt ?? ''))).toBe(false);
    });

    test.each(Object.entries(invalidStoredLayouts))(
      'returns null and logs a warning when the stored layout has %s',
      async (_, stored) => {
        const mockStore = createMockAdminStore(stored);
        const warn = vi.fn();
        const mockStrapi = {
          store: () => mockStore,
          log: { warn },
        } as unknown as Core.Strapi;

        const result = await homepageService({ strapi: mockStrapi }).getHomepageLayout(7);

        expect(result).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
      }
    );
  });

  describe('updateHomepageLayout', () => {
    test('creates new layout when none exists', async () => {
      const mockStore = createMockAdminStore(undefined);
      const mockStrapi = {
        store: () => mockStore,
      } as unknown as Core.Strapi;

      const service = homepageService({ strapi: mockStrapi });
      const next = await service.updateHomepageLayout(5, {
        widgets: [
          { uid: 'a', width: 4 },
          { uid: 'b', width: 8 },
        ],
      });

      expect(next.version).toBe(1);
      expect(Array.isArray(next.widgets)).toBe(true);
      expect(next.widgets).toEqual([
        { uid: 'a', width: 4 },
        { uid: 'b', width: 8 },
      ]);
      expect(typeof next.updatedAt).toBe('string');
      expect(Number.isNaN(Date.parse(next.updatedAt))).toBe(false);

      expect(mockStore.set).toHaveBeenCalledWith({
        key: 'homepage-layout:5',
        value: next,
      });
    });

    test('updates existing layout and persists provided widths', async () => {
      const existing = {
        version: 1,
        widgets: [
          { uid: 'x', width: 6 },
          { uid: 'y', width: 12 },
        ],
        updatedAt: new Date().toISOString(),
      };
      const mockStore = createMockAdminStore(existing);
      const mockStrapi = {
        store: () => mockStore,
      } as unknown as Core.Strapi;

      const service = homepageService({ strapi: mockStrapi });
      const updatedAt = new Date().toISOString();
      const updated = await service.updateHomepageLayout(9, {
        widgets: [
          { uid: 'x', width: 4 },
          { uid: 'y', width: 8 },
        ],
        updatedAt,
      });

      expect(updated.version).toBe(1);
      expect(updated.widgets).toEqual([
        { uid: 'x', width: 4 },
        { uid: 'y', width: 8 },
      ]);
      expect(updated.updatedAt).toBe(updatedAt);

      expect(mockStore.get).toHaveBeenCalledWith({ key: 'homepage-layout:9' });
      expect(mockStore.set).toHaveBeenCalledWith({ key: 'homepage-layout:9', value: updated });
    });

    test('removes a widget from a stored layout saved without updatedAt', async () => {
      const existing = {
        version: 1,
        widgets: [
          { uid: 'x', width: 6 },
          { uid: 'y', width: 12 },
        ],
      };
      const mockStore = createMockAdminStore(existing);
      const mockStrapi = {
        store: () => mockStore,
      } as unknown as Core.Strapi;

      const service = homepageService({ strapi: mockStrapi });
      const updated = await service.updateHomepageLayout(9, { widgets: [{ uid: 'y', width: 12 }] });

      expect(updated.widgets).toEqual([{ uid: 'y', width: 12 }]);
      expect(Number.isNaN(Date.parse(updated.updatedAt))).toBe(false);
      expect(mockStore.set).toHaveBeenCalledWith({ key: 'homepage-layout:9', value: updated });
      await expect(service.getHomepageLayout(9)).resolves.toEqual(updated);
    });

    test.each(Object.entries(invalidStoredLayouts))(
      'replaces a stored layout that has %s',
      async (_, stored) => {
        const mockStore = createMockAdminStore(stored);
        const mockStrapi = {
          store: () => mockStore,
          log: { warn: vi.fn() },
        } as unknown as Core.Strapi;

        const service = homepageService({ strapi: mockStrapi });
        const updated = await service.updateHomepageLayout(9, {
          widgets: [{ uid: 'a', width: 6 }],
        });

        expect(updated.widgets).toEqual([{ uid: 'a', width: 6 }]);
        expect(mockStore.set).toHaveBeenCalledWith({ key: 'homepage-layout:9', value: updated });
        await expect(service.getHomepageLayout(9)).resolves.toEqual(updated);
      }
    );
  });
});
