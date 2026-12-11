import type { Core } from '@strapi/types';

import { parseRestoreFromOptions } from '../data-transfer';

jest.mock('@strapi/core', () => ({
  createStrapi: jest.fn(),
  compileStrapi: jest.fn(),
}));

const mockStrapi = {
  contentTypes: {
    'api::article.article': {},
    'api::category.category': {},
    'admin::user': {},
    'plugin::content-releases.release': {},
    'plugin::upload.file': {},
    'plugin::upload.folder': {},
  },
  get: jest.fn((name: string) => {
    if (name !== 'models') {
      throw new Error(`Unexpected container lookup: ${name}`);
    }

    return {
      get: () => [
        { uid: 'strapi::core-store' },
        { uid: 'admin::mfa-factor' },
        { uid: 'admin::mfa-recovery-code' },
        { uid: 'plugin::example.internal' },
      ],
    };
  }),
} as unknown as Core.Strapi;

const PROTECTED_ADMIN_UIDS = ['admin::user', 'admin::mfa-factor', 'admin::mfa-recovery-code'];

describe('parseRestoreFromOptions', () => {
  test('full transfer deletes all entities before restore', () => {
    const restore = parseRestoreFromOptions({}, mockStrapi);

    expect(restore.entities?.include).toBeUndefined();
    expect(restore.configuration?.coreStore).toBe(true);
    expect(restore.configuration?.webhook).toBe(true);
    expect(restore.assets).toBe(true);
  });

  test('--only content preserves config and scopes entity deletion to content types', () => {
    const restore = parseRestoreFromOptions({ only: ['content'] }, mockStrapi);

    expect(restore.entities?.include).toEqual([
      'api::article.article',
      'api::category.category',
      'plugin::upload.file',
      'plugin::upload.folder',
    ]);
    expect(restore.configuration?.coreStore).toBe(false);
    expect(restore.configuration?.webhook).toBe(false);
    expect(restore.assets).toBe(false);
  });

  test('--exclude config preserves config and scopes entity deletion to content types', () => {
    const restore = parseRestoreFromOptions({ exclude: ['config'] }, mockStrapi);

    expect(restore.entities?.include).toEqual([
      'api::article.article',
      'api::category.category',
      'plugin::upload.file',
      'plugin::upload.folder',
    ]);
    expect(restore.configuration?.coreStore).toBe(false);
    expect(restore.configuration?.webhook).toBe(false);
    expect(restore.assets).toBe(true);
  });

  test('--only content,config still wipes all entities before restore', () => {
    const restore = parseRestoreFromOptions({ only: ['content', 'config'] }, mockStrapi);

    expect(restore.entities?.include).toBeUndefined();
    expect(restore.configuration?.coreStore).toBe(true);
    expect(restore.configuration?.webhook).toBe(true);
  });

  test('--only config does not delete entities before restore', () => {
    const restore = parseRestoreFromOptions({ only: ['config'] }, mockStrapi);

    expect(restore.entities?.include).toEqual([]);
    expect(restore.configuration?.coreStore).toBe(true);
    expect(restore.configuration?.webhook).toBe(true);
    expect(restore.assets).toBe(false);
  });

  test('--exclude-content-types preserves excluded types during restore', () => {
    const restore = parseRestoreFromOptions(
      { excludeContentTypes: ['plugin::upload.file', 'plugin::upload.folder'] },
      mockStrapi
    );

    expect(restore.entities?.exclude).toEqual(
      expect.arrayContaining(['plugin::upload.file', 'plugin::upload.folder'])
    );
  });

  test('--only-content-types scopes restore deletion to listed types', () => {
    const restore = parseRestoreFromOptions(
      {
        onlyContentTypes: ['api::article.article'],
        exclude: ['files'],
        filesAutoExcluded: true,
      },
      mockStrapi
    );

    expect(restore.entities?.include).toEqual(['api::article.article']);
    expect(restore.assets).toBe(false);
  });

  test('--only-content-types including upload types still restores assets when files stage is active', () => {
    const restore = parseRestoreFromOptions(
      {
        onlyContentTypes: ['plugin::upload.file', 'plugin::upload.folder'],
      },
      mockStrapi
    );

    expect(restore.assets).toBe(true);
  });

  test('--only-content-types with upload types does not restore assets when files stage is skipped', () => {
    const restore = parseRestoreFromOptions(
      {
        onlyContentTypes: ['plugin::upload.file', 'plugin::upload.folder'],
        exclude: ['files'],
      },
      mockStrapi
    );

    expect(restore.assets).toBe(false);
  });

  describe('protected admin models', () => {
    test.each([
      ['a full transfer', {}],
      ['--only content', { only: ['content'] }],
      ['--exclude config', { exclude: ['config'] }],
      ['--only content,config', { only: ['content', 'config'] }],
      ['--only config', { only: ['config'] }],
      ['--exclude-content-types', { excludeContentTypes: ['api::category.category'] }],
      ['--only-content-types', { onlyContentTypes: ['api::article.article'] }],
    ] as Array<[string, Parameters<typeof parseRestoreFromOptions>[0]]>)(
      'excludes admin content types and internal admin models for %s',
      (_label, opts) => {
        const restore = parseRestoreFromOptions(opts, mockStrapi);

        expect(restore.entities?.exclude).toEqual(expect.arrayContaining(PROTECTED_ADMIN_UIDS));
      }
    );

    test('never lists an admin uid in include, even when requested with --only-content-types', () => {
      const restore = parseRestoreFromOptions(
        { onlyContentTypes: ['api::article.article', 'admin::user'] },
        mockStrapi
      );

      // `exclude` wins over `include` in the restore strategy
      expect(restore.entities?.exclude).toEqual(expect.arrayContaining(['admin::user']));
    });

    test('does not add non-admin internal models to exclude', () => {
      const restore = parseRestoreFromOptions({}, mockStrapi);

      expect(restore.entities?.exclude).not.toContain('strapi::core-store');
      expect(restore.entities?.exclude).not.toContain('plugin::example.internal');
    });

    test('lists each excluded uid once', () => {
      const restore = parseRestoreFromOptions({ excludeContentTypes: ['admin::user'] }, mockStrapi);
      const exclude = restore.entities?.exclude ?? [];

      expect(exclude).toHaveLength(new Set(exclude).size);
    });

    test('scopes --exclude config deletion to user content types only', () => {
      const restore = parseRestoreFromOptions({ exclude: ['config'] }, mockStrapi);

      expect(restore.entities?.include?.some((uid) => uid.startsWith('admin::'))).toBe(false);
    });
  });
});
